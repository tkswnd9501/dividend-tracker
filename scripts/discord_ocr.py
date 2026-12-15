"""Owner-only OCR. Never print OCR, attachment URLs, or financial data."""
import os, re, json, subprocess, tempfile, datetime, hashlib
from decimal import Decimal
import unicodedata
from PIL import Image, ImageOps
import requests
from urllib.parse import urlparse
from pathlib import Path

TICKERS = r"VOO|QQQM|SPYI|DIVO|SCHD"
def parse_toss(text):
    text=unicodedata.normalize("NFKC",text)
    compact=re.sub(r"\s+","",text)
    if "외화배당금입금" not in compact:return None
    symbols=set(re.findall(r"\b("+TICKERS+r")\b",text.upper()))
    dates=set(re.findall(r"(20\d{2})년(\d{1,2})월(\d{1,2})일",compact))
    if len(symbols)!=1 or len(dates)!=1:return None
    def usd(label):
        matches=re.findall(label+r"[:：]?\$([0-9]+(?:\.[0-9]{1,2})?)(?![0-9.])",compact)
        if len(matches)!=1:raise ValueError()
        return Decimal(matches[0])
    try:
        date=datetime.date(*map(int,next(iter(dates))))
        gross=usd(r"총금액\(세전\)")
        tax=usd("외국납부세금")
        fee=usd("수수료")
        net=gross-tax-fee
        header=re.split(r"거래\s*유형",text,maxsplit=1)[0]
        displayed=re.findall(r"\$\s*([0-9]+(?:\.[0-9]{1,2})?)(?![0-9.])",header)
        if len(displayed)!=1 or Decimal(displayed[0])!=net or net<=0 or date>datetime.date.today():return None
        return dict(date=date.isoformat(),symbol=next(iter(symbols)),amount=float(net),currency="USD")
    except (ValueError,ArithmeticError):return None

def recognize_receipt_regions(im,path):
    # Toss receipt layout: locate header and five rows separately.
    # Coordinates are relative to the full portrait screenshot.
    def scan(box,lang,mode):
        w,h=im.size
        crop=im.crop(tuple(int(v*s) for v,s in zip(box,(w,h,w,h))))
        scale=max(2, min(4, 1400/max(1,crop.width)))
        crop=ImageOps.autocontrast(crop.resize((int(crop.width*scale),int(crop.height*scale))))
        crop=ImageOps.expand(crop,border=20,fill=255)
        f=path.with_name("region.png")
        crop.save(f)
        out=subprocess.run(["tesseract",str(f),"stdout","-l",lang,"--psm",str(mode)],capture_output=True,timeout=20,check=True)
        return unicodedata.normalize("NFKC",out.stdout.decode("utf-8",errors="replace")).strip()
    header=scan((.04,.18,.45,.29),"eng",6)
    symbols=set(re.findall(r"\b("+TICKERS+r")\b",header.upper()))
    kind=scan((.50,.33,.99,.37),"kor",7)
    date_text=scan((.45,.385,.99,.43),"kor+eng",7)
    dates=set(re.findall(r"(20\d{2})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일",date_text))
    print("Region checks: ticker="+str(len(symbols)==1)+" kind="+str("외화배당금입금" in re.sub(r"\s+","",kind))+" date="+str(len(dates)==1))
    if len(symbols)!=1 or len(dates)!=1 or "외화배당금입금" not in re.sub(r"\s+","",kind):return None
    def amount(text):
        vals=re.findall(r"\$\s*(\d+(?:\.\d{1,2})?)(?![\d.])",text)
        return Decimal(vals[0]) if len(vals)==1 else None
    net=amount(header)
    vals=[]
    for y1,y2,label in [(.442,.482,"총금액세전"),(.498,.538,"외국납부세금"),(.554,.594,"수수료")]:
        left=scan((.035,y1,.48,y2),"kor",7)
        normalized=re.sub(r"[\s()（）]","",left)
        right=scan((.68,y1,.99,y2),"eng",7)
        val=amount(right)
        print("Region field:",label,"label_ok:",label in normalized,"amount_ok:",val is not None)
        if val is None:return None
        vals.append(val)
    gross,tax,fee=vals
    if net is None or net<=0 or gross-tax-fee!=net:return None
    try:date=datetime.date(*map(int,next(iter(dates))))
    except ValueError:return None
    if date>datetime.date.today():return None
    return dict(date=date.isoformat(),symbol=next(iter(symbols)),amount=float(net),currency="USD")

def recognize(path):
    # Sparse mobile receipts need different segmentation from dense paragraphs.
    # Crop status/navigation bars, upscale small labels and retain row alignment.
    with Image.open(path) as im:
        if im.width*im.height>20_000_000: return None
        im=ImageOps.exif_transpose(im).convert("L")
        if im.height/im.width>1.7:
            regional=recognize_receipt_regions(im,path)
            if regional:return regional
        w,h=im.size
        cropped=im.crop((0,int(h*.07),w,int(h*.82)))
        scale=min(3,max(1,1800/cropped.width))
        cropped=ImageOps.autocontrast(cropped.resize((int(cropped.width*scale),int(cropped.height*scale))))
        variants=[(cropped,6),(cropped,11)]
        candidates=[]
        for i,(image,mode) in enumerate(variants):
            variant=path.with_name("ocr-"+str(i)+".png")
            image.save(variant)
            out=subprocess.run(["tesseract",str(variant),"stdout","-l","kor+eng","--psm",str(mode)],capture_output=True,timeout=45,check=True)
            candidate=parse(out.stdout.decode("utf-8",errors="replace"))
            if candidate:candidates.append(candidate)
        if candidates and all(c==candidates[0] for c in candidates):return candidates[0]
        # OCR column labels and amounts independently by matching their vertical position.
        # Only use a receipt with verified transaction type, date, and matching net total.
        import csv,io
        out=subprocess.run(["tesseract",str(path.with_name("ocr-0.png")),"stdout","-l","kor+eng","--psm","11","tsv"],capture_output=True,timeout=45,check=True)
        rows=[]
        for r in csv.DictReader(io.StringIO(out.stdout.decode("utf-8",errors="replace")),delimiter="\t"):
            if r.get("text","").strip() and r.get("level")=="5":
                rows.append((int(r["top"])+int(r["height"])/2,int(r["left"]),int(r["height"]),r["text"]))
        lines=[]
        for y,x,height,word in sorted(rows):
            match=next((line for line in lines if abs(line[0]-y)<=max(5,height*.55)),None)
            if match:match[1].append((x,word))
            else:lines.append([y,[(x,word)]])
        text="\n".join(" ".join(word for x,word in sorted(words)) for y,words in sorted(lines))
        candidate=parse(text)
        if candidates and candidate!=candidates[0]:return None
        return candidate

def parse(text):
    if '외화배당금입금' in re.sub(r'\s+', '', text):return parse_toss(text)
    # Require explicit net amount, currency and date; never infer from other amounts.
    if not re.search(r"배당|분배금", text): return None
    symbols = set(re.findall(r"\b("+TICKERS+r")\b", text.upper()))
    dates = set(re.findall(r"\b(20\d{2})[./-]\s*(\d{1,2})[./-]\s*(\d{1,2})\b",text))
    amounts = re.findall(r"(?:세후\s*(?:배당금|수령액|입금액)?|실\s*(?:수령액|입금액|지급액))\s*[:：]?\s*(\$)?\s*([\d,]+(?:\.\d+)?)\s*(USD|KRW|원|달러)?",text)
    if len(symbols)!=1 or len(dates)!=1 or len(amounts)!=1:return None
    dollar,n,unit=amounts[0]
    currency="USD" if (dollar or unit in ("USD","달러")) else "KRW" if unit in ("KRW","원") else None
    if not currency or (dollar and unit in ("KRW","원")):return None
    try:
        date=datetime.date(*map(int,next(iter(dates))))
        amount=float(n.replace(",",""))
        if date>datetime.date.today() or not 0<amount<=1e10:return None
        return dict(date=date.isoformat(),symbol=next(iter(symbols)),amount=amount,currency=currency)
    except ValueError:return None

def main():
    token,channel,owner=(os.environ[k] for k in ("DISCORD_BOT_TOKEN","DISCORD_CHANNEL_ID","DISCORD_OWNER_ID"))
    token,channel,owner=token.strip(),channel.strip(),owner.strip()
    if not token:raise RuntimeError("Bot token missing")
    if not re.fullmatch(r"\d{17,20}",channel):raise RuntimeError("Channel ID format invalid")
    if not re.fullmatch(r"\d{17,20}",owner):raise RuntimeError("Owner ID format invalid")
    s=requests.Session();s.headers.update({"Authorization":"Bot "+token,"User-Agent":"DiscordBot (dividend-tracker, 1.0)"})
    base="https://discord.com/api/v10/channels/"+channel+"/messages"
    def call(method,url,**kw):
        stage = "bot identity" if url.endswith("/users/@me") else "reaction" if "/reactions/" in url else "channel history" if method=="GET" else "send reply"
        try:
            r=s.request(method,url,timeout=20,**kw)
        except requests.RequestException:
            raise RuntimeError(stage+": network request failed") from None
        if not r.ok:
            code=r.json().get("code") if r.headers.get("Content-Type","").startswith("application/json") else None
            raise RuntimeError(stage+": HTTP "+str(r.status_code)+" Discord code "+str(code if isinstance(code,int) else "unknown"))
        return r
    bot=call("GET","https://discord.com/api/v10/users/@me").json()["id"]
    print("Bot authentication OK")
    messages=call("GET",base,params={"limit":100}).json()
    print("Channel history access OK")
    channel_info=call("GET",base.removesuffix("/messages")).json()
    guild=channel_info.get("guild_id")
    print("Target is guild text channel:",channel_info.get("type")==0)
    print("Target is general channel:",channel_info.get("name") in ("일반","general"))
    if not guild or channel_info.get("type")!=0:raise RuntimeError("DIAG: target must be guild text channel")
    guild_info=call("GET","https://discord.com/api/v10/guilds/"+guild).json()
    verified_owner=guild_info.get("owner_id","")
    if not re.fullmatch(r"\d{17,20}",verified_owner) or verified_owner==bot:raise RuntimeError("DIAG: guild owner verification failed")
    print("Configured ID matches verified server owner:",owner==verified_owner)
    owner=verified_owner
    print("Authorization: verified guild owner only")
    link=os.environ.get("OCR_MESSAGE_LINK","").strip()
    if link:
        match=re.fullmatch(r"https://(?:canary\.|ptb\.)?discord\.com/channels/(\d{17,20})/(\d{17,20})/(\d{17,20})/?",link)
        if not match:raise RuntimeError("DIAG: invalid message link")
        if match.group(1)!=guild or match.group(2)!=channel:raise RuntimeError("DIAG: message link points to different channel")
        exact=call("GET",base+"/"+match.group(3)).json()
        print("Exact message author matches owner:",exact.get("author",{}).get("id")==owner)
        print("Exact message attachment count:",len(exact.get("attachments",[])))
        messages=[exact]+[m for m in messages if m.get("id")!=exact.get("id")]
        if exact.get("author",{}).get("id")!=owner:raise RuntimeError("DIAG: exact message author differs from configured owner")
        if not exact.get("attachments"):raise RuntimeError("DIAG: exact message has no visible attachments")

    humans=[m for m in messages if not m.get("author",{}).get("bot") and m.get("author",{}).get("id")]
    owned=[m for m in humans if m["author"]["id"]==owner]
    print("Total messages:",len(messages))
    print("Human messages:",len(humans))
    print("Distinct human authors:",len({m["author"]["id"] for m in humans}))
    print("Human messages with attachments:",sum(bool(m.get("attachments")) for m in humans))
    print("Owner ID equals bot ID:",owner==bot)
    print("Owner ID equals channel ID:",owner==channel)
    print("Owner ID matches fetched human author:",bool(owned))
    print("Owner messages with visible text:",sum(bool(m.get("content")) for m in owned))
    print("Owner messages already marked:",sum(any(x.get("me") and x.get("emoji",{}).get("name") in ("✅","❓") for x in m.get("reactions",[])) for m in owned))
    if not messages:
        raise RuntimeError("DIAG: empty channel history; check channel and Read Message History")
    if not owned:
        print("No messages from verified guild owner in recent history");return
    if not any(m.get("attachments") for m in owned):
        print("No visible owner attachments; check Message Content Intent and upload");return

    print("Owner messages:",sum(m.get("author",{}).get("id")==owner for m in messages))
    print("Owner messages with attachments:",sum(m.get("author",{}).get("id")==owner and bool(m.get("attachments")) for m in messages))
    processed=False
    for m in ([exact] if link else reversed(messages)):
        if m.get("author",{}).get("id")!=owner or m.get("author",{}).get("bot"):continue
        mid=m["id"]
        # A failed legacy attempt is eligible once under this OCR revision.
        if any(x.get("me") and x.get("emoji",{}).get("name") in ("✅","🧾") for x in m.get("reactions",[])):continue
        if any(x.get("author",{}).get("id")==bot and (x.get("message_reference") or {}).get("message_id")==mid and (x.get("content","").startswith("[DIVIDEND-OCR v3]")or x.get("content","").startswith("[DIVIDEND-OCR v2] {") or x.get("content","").startswith("[DIVIDEND-OCR] {")) for x in messages):continue
        imgs=[a for a in m.get("attachments",[]) if (a.get("content_type") or "").split(";")[0] in ("image/png","image/jpeg","image/webp")]
        if not imgs:continue
        print("Eligible owner image message found")
        candidate=None
        if len(imgs)==1 and 0<imgs[0].get("size",0)<=8_000_000:
            u=urlparse(imgs[0]["url"])
            if u.scheme=="https" and u.hostname in ("cdn.discordapp.com","media.discordapp.net") and u.path.startswith("/attachments/"):
                with tempfile.TemporaryDirectory() as tmp:
                    path=Path(tmp)/"image"
                    with requests.get(imgs[0]["url"],stream=True,timeout=20,allow_redirects=False) as r:
                        if r.status_code!=200:raise ValueError()
                        size=0
                        with path.open("wb") as f:
                            for chunk in r.iter_content(65536):
                                size+=len(chunk)
                                if size>8_000_000:raise ValueError()
                                f.write(chunk)
                    candidate=recognize(path)
                    print("Receipt recognition accepted:",bool(candidate))
        content="[DIVIDEND-OCR v3] "
        if candidate:
            content+=json.dumps(candidate,ensure_ascii=False,separators=(",",":"))+"\nOCR 후보입니다. 날짜·종목·세후 금액을 확인하세요. 트래커 자동 저장은 아직 연결되지 않았습니다."
        else:content+="명확한 날짜, 종목, 세후 수령액 및 통화를 확인하지 못했습니다. 자동 등록하지 않습니다."
        call("POST",base,json={"content":content,"message_reference":{"message_id":mid,"fail_if_not_exists":True},"allowed_mentions":{"parse":[],"replied_user":False},"nonce":mid+"-v3","enforce_nonce":True})
        from urllib.parse import quote
        call("PUT",base+"/"+mid+"/reactions/"+quote("✅" if candidate else "🧾")+"/@me")
        processed=True
        print("Discord reply and reaction sent; OCR candidate:",bool(candidate))
        # Process remaining eligible images on subsequent automatic ticks.
        break
    if not processed:
        print("No new supported image: already processed or unsupported attachment type")
if __name__=="__main__":
    try:main()
    except RuntimeError as exc:
        # Only internally constructed diagnostic messages are allowed.
        raise SystemExit(str(exc) if str(exc) in ("DIAG: target must be guild text channel","DIAG: guild owner verification failed","DIAG: invalid message link","DIAG: message link points to different channel","DIAG: exact message author differs from configured owner","DIAG: exact message has no visible attachments","DIAG: empty channel history; check channel and Read Message History","DIAG: no matching owner; check owner ID and target channel","DIAG: no visible owner attachments; check Message Content Intent and upload") or re.fullmatch(r"(?:Bot token missing|Channel ID format invalid|Owner ID format invalid|(?:bot identity|reaction|channel history|send reply): (?:network request failed|HTTP \d{3} Discord code (?:\d+|unknown)))",str(exc)) else "OCR runtime failure") from None
    except Exception as exc:
        raise SystemExit("OCR job failed: "+type(exc).__name__) from None
