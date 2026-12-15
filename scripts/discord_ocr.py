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
    if not all(re.fullmatch(r"\d{17,20}",x) for x in (channel,owner)):raise ValueError()
    s=requests.Session();s.headers.update({"Authorization":"Bot "+token,"User-Agent":"DiscordBot (dividend-tracker, 1.0)"})
    base="https://discord.com/api/v10/channels/"+channel+"/messages"
    def call(method,url,**kw):
        r=s.request(method,url,timeout=20,**kw);r.raise_for_status();return r
    messages=call("GET",base,params={"limit":100}).json()
    bot=call("GET","https://discord.com/api/v10/users/@me").json()["id"]
    for m in reversed(messages):
        if m.get("author",{}).get("id")!=owner or m.get("author",{}).get("bot"):continue
        mid=m["id"]
        if any(x.get("me") and x.get("emoji",{}).get("name") in ("✅","❓") for x in m.get("reactions",[])):continue
        if any(x.get("author",{}).get("id")==bot and x.get("message_reference",{}).get("message_id")==mid and x.get("content","").startswith("[DIVIDEND-OCR]") for x in messages):continue
        imgs=[a for a in m.get("attachments",[]) if a.get("content_type","").split(";")[0] in ("image/png","image/jpeg","image/webp")]
        if not imgs:continue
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
        break
if __name__=="__main__":
    try:main()
    except Exception:
        raise SystemExit("OCR job failed; no private details logged") from None
