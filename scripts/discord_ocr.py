"""Owner-only OCR. Never print OCR, attachment URLs, or financial data."""
import os, re, json, subprocess, tempfile, datetime, hashlib
import requests
from urllib.parse import urlparse
from pathlib import Path

TICKERS = r"VOO|QQQM|SPYI|DIVO|SCHD"
def parse(text):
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
    if guild:
        member=s.get("https://discord.com/api/v10/guilds/"+guild+"/members/"+owner,timeout=20)
        print("Configured owner guild membership HTTP:",member.status_code)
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
        raise RuntimeError("DIAG: no matching owner; check owner ID and target channel")
    if not any(m.get("attachments") for m in owned):
        raise RuntimeError("DIAG: no visible owner attachments; check Message Content Intent and upload")

    print("Owner messages:",sum(m.get("author",{}).get("id")==owner for m in messages))
    print("Owner messages with attachments:",sum(m.get("author",{}).get("id")==owner and bool(m.get("attachments")) for m in messages))
    processed=False
    for m in ([exact] if link else reversed(messages)):
        if m.get("author",{}).get("id")!=owner or m.get("author",{}).get("bot"):continue
        mid=m["id"]
        if any(x.get("me") and x.get("emoji",{}).get("name") in ("✅","❓") for x in m.get("reactions",[])):continue
        if any(x.get("author",{}).get("id")==bot and x.get("message_reference",{}).get("message_id")==mid and x.get("content","").startswith("[DIVIDEND-OCR]") for x in messages):continue
        imgs=[a for a in m.get("attachments",[]) if a.get("content_type","").split(";")[0] in ("image/png","image/jpeg","image/webp")]
        if not imgs:continue
        print("Eligible owner image message found")
        candidate=None
        if len(imgs)==1 and 0<imgs[0].get("size",0)<=8_000_000:
            u=urlparse(imgs[0]["url"])
            if u.scheme=="https" and u.hostname=="cdn.discordapp.com" and u.path.startswith("/attachments/"):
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
                    out=subprocess.run(["tesseract",str(path),"stdout","-l","kor+eng","--psm","6"],capture_output=True,timeout=45,check=True)
                    candidate=parse(out.stdout.decode("utf-8",errors="replace"))
        content="[DIVIDEND-OCR] "
        if candidate:
            content+=json.dumps(candidate,ensure_ascii=False,separators=(",",":"))+"\nOCR 후보입니다. 날짜·종목·세후 금액을 확인한 뒤 이 답글에 ✅ 반응을 달면 승인됩니다. USD는 웹에서 실제 입금 환율을 입력해야 합니다."
        else:content+="명확한 날짜, 종목, 세후 수령액 및 통화를 확인하지 못했습니다. 자동 등록하지 않습니다."
        call("POST",base,json={"content":content,"message_reference":{"message_id":mid,"fail_if_not_exists":True},"allowed_mentions":{"parse":[],"replied_user":False},"nonce":mid,"enforce_nonce":True})
        from urllib.parse import quote
        call("PUT",base+"/"+mid+"/reactions/"+quote("✅" if candidate else "❓")+"/@me")
        processed=True
        print("Discord reply and reaction sent; OCR candidate:",bool(candidate))
        break
    if not processed:
        print("No new supported image: already processed or unsupported attachment type")
if __name__=="__main__":
    try:main()
    except RuntimeError as exc:
        # Only internally constructed diagnostic messages are allowed.
        raise SystemExit(str(exc) if str(exc) in ("DIAG: invalid message link","DIAG: message link points to different channel","DIAG: exact message author differs from configured owner","DIAG: exact message has no visible attachments","DIAG: empty channel history; check channel and Read Message History","DIAG: no matching owner; check owner ID and target channel","DIAG: no visible owner attachments; check Message Content Intent and upload") or re.fullmatch(r"(?:Bot token missing|Channel ID format invalid|Owner ID format invalid|(?:bot identity|reaction|channel history|send reply): (?:network request failed|HTTP \d{3} Discord code (?:\d+|unknown)))",str(exc)) else "OCR runtime failure") from None
    except Exception as exc:
        raise SystemExit("OCR job failed: "+type(exc).__name__) from None
