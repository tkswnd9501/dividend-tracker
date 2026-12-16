"""디스코드 채널에 올린 토스 배당 스크린샷/문구를 읽어 data/dividends.csv 에 추가합니다.

- 서버 주인(DISCORD_OWNER_ID)이 올린 메시지만 처리
- 처리한 메시지에는 봇이 ✅(기록됨) / ♻️(이미 있음) / ❌(인식 실패) 반응을 남겨 다시 처리하지 않음
- 인식 결과는 답장으로 알려줌

지원 형식
  1) 토스 배당 상세 화면 스크린샷 (외화배당금입금 화면)
  2) 토스 알림/상세 화면 문구를 복사한 텍스트
  3) 직접 입력: "SCHD 0.12"  /  "2026-12-15 SCHD 0.12 세전 0.14"
"""
from __future__ import annotations

import csv
import datetime as dt
import os
import re
import subprocess
import sys
import tempfile
import unicodedata
from decimal import Decimal, InvalidOperation
from pathlib import Path
from urllib.parse import quote, urlparse

import requests
import yaml
from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
CSV_PATH = DATA / "dividends.csv"
KST = dt.timezone(dt.timedelta(hours=9))
API = "https://discord.com/api/v10"
DONE = ("✅", "♻️", "❌")
FIELDS = ["date", "ticker", "amount", "currency", "gross", "reinvest_ticker", "reinvest_qty", "reinvest_price_usd", "memo"]


def tickers() -> list[str]:
    out = set()
    for f, keys in (("holdings.yml", ("holdings",)), ("accounts.yml", ("pension", "isa"))):
        p = DATA / f
        d = yaml.safe_load(p.read_text(encoding="utf-8")) if p.exists() else {}
        for k in keys:
            for h in (d or {}).get(k) or []:
                out.add(str(h["ticker"]).upper().split(".")[0])
    return sorted(out, key=len, reverse=True)


TICKERS = tickers()
TK_RE = r"\b(" + "|".join(map(re.escape, TICKERS)) + r")\b" if TICKERS else r"(?!x)x"


def D(s: str) -> Decimal | None:
    try:
        return Decimal(s.replace(",", ""))
    except (InvalidOperation, AttributeError):
        return None


# ───────── 텍스트 해석 ─────────
def parse_text(text: str, fallback_date: dt.date) -> dict | None:
    text = unicodedata.normalize("NFKC", text or "").strip()
    if not text:
        return None
    compact = re.sub(r"\s+", "", text)
    syms = set(re.findall(TK_RE, text.upper()))
    if len(syms) != 1:
        return None
    sym = syms.pop()

    # 날짜: 2026년 12월 15일 / 2026-12-15 / 12월 15일 / 12/15
    date = None
    m = re.search(r"(20\d{2})년(\d{1,2})월(\d{1,2})일", compact) or re.search(r"(20\d{2})[./-](\d{1,2})[./-](\d{1,2})", text)
    if m:
        date = dt.date(*map(int, m.groups()))
    else:
        m = re.search(r"(\d{1,2})월(\d{1,2})일", compact) or re.search(r"(?<![\d.])(\d{1,2})/(\d{1,2})(?![\d/])", text)
        if m:
            date = dt.date(fallback_date.year, int(m.group(1)), int(m.group(2)))
            if date > fallback_date:
                date = date.replace(year=date.year - 1)
    date = date or fallback_date

    def labeled(label: str) -> Decimal | None:
        mm = re.search(label + r"[:：]?\$?([0-9][0-9,]*(?:\.[0-9]+)?)", compact)
        return D(mm.group(1)) if mm else None

    gross, tax, fee = labeled(r"총금액\(?세전\)?"), labeled("외국납부세금"), labeled("수수료")
    gross = gross or labeled("세전")
    net = labeled(r"(?:세후|실수령액|입금액|실입금액)")
    currency = "KRW" if re.search(r"[0-9]원", compact) and "$" not in compact else "USD"

    if net is None and gross is not None and tax is not None:
        net = gross - tax - (fee or 0)
    if net is None:
        # 문구 속 금액 중 세전/세금/수수료가 아닌 첫 금액 (예: "SCHD 배당금 $0.12 입금")
        cleaned = compact
        for lab in (r"총금액\(?세전\)?", "세전", "외국납부세금", "수수료"):
            cleaned = re.sub(lab + r"[:：]?\$?[0-9][0-9,]*(?:\.[0-9]+)?", "", cleaned)
        cleaned = re.sub(r"20\d{2}[년./-]\d{1,2}[월./-]\d{1,2}일?|\d{1,2}월\d{1,2}일|\d{1,2}:\d{2}", "", cleaned)
        amts = re.findall(r"\$([0-9][0-9,]*(?:\.[0-9]+)?)", cleaned) or re.findall(r"(?<![0-9A-Za-z])([0-9][0-9,]*(?:\.[0-9]+)?)(?:원|달러|USD)?", cleaned.replace(sym, " "))
        if not amts:
            return None
        net = D(amts[0])
    is_dividend_word = bool(re.search(r"배당|분배", compact))
    is_manual = bool(re.fullmatch(r"(?:20\d{2}-\d{1,2}-\d{1,2}\s+)?[A-Za-z0-9.]+\s+\$?[0-9.,]+(?:\s*(?:원|USD|달러))?(?:\s+세전\s*\$?[0-9.,]+)?", text))
    if not (is_dividend_word or is_manual):
        return None
    if net is None or net <= 0 or net > Decimal("1e9") or date > fallback_date:
        return None
    return {"date": date.isoformat(), "ticker": sym, "amount": f"{net.normalize():f}", "currency": currency,
            "gross": f"{gross.normalize():f}" if gross is not None else ""}


# ───────── 스크린샷 OCR (토스 배당 상세 화면) ─────────
def ocr(path: Path, lang: str, psm: int) -> str:
    out = subprocess.run(["tesseract", str(path), "stdout", "-l", lang, "--psm", str(psm)], capture_output=True, timeout=60, check=True)
    return unicodedata.normalize("NFKC", out.stdout.decode("utf-8", errors="replace"))


def receipt_regions(im: Image.Image, tmp: Path) -> dict | None:
    """토스 '외화배당금입금' 상세 화면의 고정 위치를 영역별로 읽기."""
    def scan(box, lang, psm):
        w, h = im.size
        crop = im.crop(tuple(int(v * s) for v, s in zip(box, (w, h, w, h))))
        scale = max(2, min(4, 1400 / max(1, crop.width)))
        crop = ImageOps.autocontrast(crop.resize((int(crop.width * scale), int(crop.height * scale))))
        crop = ImageOps.expand(crop, border=20, fill=255)
        f = tmp / "region.png"
        crop.save(f)
        return ocr(f, lang, psm).strip()

    header = scan((.04, .18, .45, .29), "eng", 6)
    syms = set(re.findall(TK_RE, header.upper()))
    kind = re.sub(r"\s+", "", scan((.50, .33, .99, .37), "kor", 7))
    dtext = re.sub(r"\s+", "", scan((.45, .385, .99, .43), "kor+eng", 7))
    dates = re.findall(r"(20\d{2})년(\d{1,2})월(\d{1,2})일", dtext)
    if len(syms) != 1 or len(dates) != 1 or "배당" not in kind:
        return None

    def amount(t):
        v = re.findall(r"\$\s*(\d+(?:\.\d{1,2})?)(?![\d.])", t)
        return Decimal(v[0]) if len(v) == 1 else None

    net = amount(header)
    vals = [amount(scan((.68, y1, .99, y2), "eng", 7)) for y1, y2 in ((.442, .482), (.498, .538), (.554, .594))]
    if net is None or any(v is None for v in vals):
        return None
    gross, tax, fee = vals
    if gross - tax - fee != net or net <= 0:
        return None
    return {"date": dt.date(*map(int, dates[0])).isoformat(), "ticker": syms.pop(), "amount": f"{net:f}",
            "currency": "USD", "gross": f"{gross:f}"}


def recognize_image(path: Path, msg_date: dt.date) -> dict | None:
    with Image.open(path) as im:
        if im.width * im.height > 25_000_000:
            return None
        im = ImageOps.exif_transpose(im).convert("L")
        if im.height / im.width > 1.7:
            r = receipt_regions(im, path.parent)
            if r:
                return r
        # 일반 화면: 전체 OCR 후 텍스트 해석
        w, h = im.size
        crop = im.crop((0, int(h * .06), w, int(h * .85)))
        scale = min(3, max(1, 1800 / crop.width))
        crop = ImageOps.autocontrast(crop.resize((int(crop.width * scale), int(crop.height * scale))))
        f = path.parent / "full.png"
        crop.save(f)
        for psm in (6, 11, 4):
            r = parse_text(ocr(f, "kor+eng", psm), msg_date)
            if r and r.get("gross"):  # 스크린샷은 세전·세후가 맞아떨어질 때만 신뢰
                return r
        return None


# ───────── CSV ─────────
def read_rows() -> list[dict]:
    if not CSV_PATH.exists():
        return []
    with CSV_PATH.open(encoding="utf-8") as f:
        return list(csv.DictReader(f))


def append_row(rec: dict, memo: str) -> None:
    rows = read_rows()
    rows.append({**{k: "" for k in FIELDS}, **rec, "memo": memo})
    rows.sort(key=lambda r: r["date"])
    with CSV_PATH.open("w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=FIELDS, extrasaction="ignore")
        w.writeheader()
        w.writerows(rows)


def exists(rec: dict) -> bool:
    for r in read_rows():
        if r["date"] == rec["date"] and r["ticker"].upper() == rec["ticker"] and D(r["amount"]) == D(rec["amount"]):
            return True
    return False


# ───────── 디스코드 ─────────
def main() -> int:
    token = os.environ.get("DISCORD_BOT_TOKEN", "").strip()
    channel = os.environ.get("DISCORD_CHANNEL_ID", "").strip()
    owner = os.environ.get("DISCORD_OWNER_ID", "").strip()
    if not (token and channel and owner):
        print("디스코드 Secrets 가 없어 건너뜁니다.")
        return 0
    s = requests.Session()
    s.headers.update({"Authorization": "Bot " + token, "User-Agent": "DiscordBot (dividend-tracker, 2.0)"})

    def call(method, path, **kw):
        r = s.request(method, API + path, timeout=20, **kw)
        if r.status_code == 429:
            import time
            time.sleep(float(r.json().get("retry_after", 1)) + .2)
            r = s.request(method, API + path, timeout=20, **kw)
        if not r.ok:
            raise RuntimeError(f"Discord {method} {path.split('?')[0]} → HTTP {r.status_code}")
        return r

    base = f"/channels/{channel}/messages"
    # 처리 대상: Secrets 의 OWNER_ID + 디스코드 서버 주인 (ID 를 잘못 넣어도 동작하도록)
    owners = {owner}
    info = call("GET", f"/channels/{channel}").json()
    if info.get("guild_id"):
        g = call("GET", f"/guilds/{info['guild_id']}").json()
        if g.get("owner_id"):
            owners.add(g["owner_id"])
            print(f"서버 주인 ID 와 Secrets 의 DISCORD_OWNER_ID 일치: {g['owner_id'] == owner}")
    msgs = call("GET", base, params={"limit": 50}).json()
    # 내가 쓴 메시지 + 이 채널 웹훅으로 들어온 메시지(휴대폰 MacroDroid 가 토스 알림을 전달)
    mine = [m for m in msgs if (m.get("author", {}).get("id") in owners and not m.get("author", {}).get("bot")) or m.get("webhook_id")]
    print(f"최근 메시지 {len(msgs)}개 · 내 메시지 {len(mine)}개 · 글 있는 것 {sum(bool((m.get('content') or '').strip()) for m in mine)}개 · 이미지 있는 것 {sum(bool(m.get('attachments')) for m in mine)}개")
    added = 0
    for m in reversed(mine):  # 오래된 것부터
        if any(x.get("me") and x.get("emoji", {}).get("name") in DONE for x in m.get("reactions", [])):
            continue
        if re.match(r"^\s*자동\s*매수", m.get("content") or "") or re.search(r"구매\s*성공", m.get("content") or "") or re.match(r"^\s*티커\s", m.get("content") or ""):
            continue  # 자동매수 명령·매수 알림은 Cloudflare 워커가 처리
        mdate = dt.datetime.fromisoformat(m["timestamp"]).astimezone(KST).date()
        imgs = [a for a in m.get("attachments", []) if (a.get("content_type") or "").split(";")[0] in ("image/png", "image/jpeg", "image/webp")]
        if not imgs and not (m.get("content") or "").strip():
            continue

        recs: list[dict] = []
        for a in imgs[:5]:
            u = urlparse(a["url"])
            if u.scheme != "https" or u.hostname not in ("cdn.discordapp.com", "media.discordapp.net") or a.get("size", 0) > 10_000_000:
                continue
            with tempfile.TemporaryDirectory() as tmp:
                p = Path(tmp) / "img"
                r = requests.get(a["url"], timeout=30)
                if r.ok:
                    p.write_bytes(r.content)
                    rec = recognize_image(p, mdate)
                    if rec:
                        recs.append(rec)
        if not imgs:
            for chunk in re.split(r"\n\s*\n", m["content"]):  # 빈 줄로 여러 건 구분 가능
                rec = parse_text(chunk, mdate)
                if rec:
                    recs.append(rec)

        lines, emoji = [], "❌"
        for rec in recs:
            label = f"{rec['date']} {rec['ticker']} " + (f"${rec['amount']}" if rec["currency"] == "USD" else f"{int(D(rec['amount'])):,}원") + (f" (세전 ${rec['gross']})" if rec.get("gross") else "")
            if exists(rec):
                lines.append("♻️ 이미 있음: " + label)
                emoji = "♻️" if emoji == "❌" else emoji
            else:
                append_row(rec, "디스코드 자동 기록")
                added += 1
                lines.append("✅ 기록: " + label)
                emoji = "✅"
        if not recs:
            lines.append("❌ 배당 내역을 읽지 못했어요. 이렇게 보내주세요: `2026-12-15 SCHD 0.12 세전 0.14` (날짜·세전 생략 가능)")
        call("POST", base, json={"content": "\n".join(lines), "message_reference": {"message_id": m["id"], "fail_if_not_exists": False},
                                  "allowed_mentions": {"parse": []}})
        call("PUT", f"{base}/{m['id']}/reactions/{quote(emoji)}/@me")
        print(f"메시지 처리: {emoji} {len(recs)}건")
    print(f"새로 추가된 배당 기록: {added}건")
    gh_out = os.environ.get("GITHUB_OUTPUT")
    if gh_out:
        with open(gh_out, "a") as f:
            f.write(f"added={added}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
