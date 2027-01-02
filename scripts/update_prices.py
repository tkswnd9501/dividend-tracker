"""시세·배당·환율을 받아 data/prices.json 과 data/history.csv 를 갱신합니다.

GitHub Actions(.github/workflows/update-prices.yml)에서 실행됩니다.
"""
from __future__ import annotations

import csv
import datetime as dt
import json
import math
from pathlib import Path

import pandas as pd
import yaml
import yfinance as yf

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
KST = dt.timezone(dt.timedelta(hours=9))
PAY_LAG_DAYS = 5
BUY_RATE = 0.991  # 토스 주식 모으기: 1,000원 주문 → 약 991원 매수 (환전 등)  # 배당락일 → 국내 증권사 입금까지 대략적인 차이


def load_yaml(name: str) -> dict:
    p = DATA / name
    if not p.exists():
        return {}
    return yaml.safe_load(p.read_text(encoding="utf-8")) or {}


def all_tickers() -> dict[str, str]:
    out: dict[str, str] = {}
    for h in load_yaml("holdings.yml").get("holdings") or []:
        out[str(h["ticker"])] = h.get("name") or h["ticker"]
    acc = load_yaml("accounts.yml")
    for key in ("pension", "isa"):
        for h in acc.get(key) or []:
            out[str(h["ticker"])] = h.get("name") or h["ticker"]
    ct = (load_yaml("settings.yml").get("projection") or {}).get("contribution_ticker")
    if ct and ct not in out:
        out[str(ct)] = str(ct)
    return out


def num(x) -> float | None:
    try:
        v = float(x)
        return None if math.isnan(v) else v
    except (TypeError, ValueError):
        return None


def dividend_info(divs: pd.Series, today: dt.date) -> dict:
    if divs is None or divs.empty:
        return {"ttm_dps": 0.0, "events": [], "div_cagr_5y": None}
    s = divs.copy()
    s.index = [d.date() for d in pd.to_datetime(s.index)]

    # 최근 12개월 배당: 예상 입금월별로 하나씩만 (월배당 13회 중복 방지)
    by_month: dict[int, dict] = {}
    for d, amt in s.items():
        if (today - d).days > 370 or d > today:
            continue
        pay = d + dt.timedelta(days=PAY_LAG_DAYS)
        m = pay.month
        if m not in by_month or by_month[m]["ex_date"] < d.isoformat():
            by_month[m] = {"ex_date": d.isoformat(), "amount": float(amt), "pay_month": m}
    events = sorted(by_month.values(), key=lambda e: e["ex_date"])
    ttm = sum(e["amount"] for e in events)

    # 연간 배당 합계로 최근 5년 CAGR (첫 해는 일부만 지급됐을 수 있어 제외)
    yearly: dict[int, float] = {}
    for d, amt in s.items():
        yearly[d.year] = yearly.get(d.year, 0.0) + float(amt)
    first_year = min(yearly) if yearly else today.year
    last_full = today.year - 1
    full_years = [y for y in yearly if first_year < y <= last_full]
    cagr = None
    if len(full_years) >= 2:
        start = max(min(full_years), last_full - 5)
        n = last_full - start
        a0, a1 = yearly.get(start, 0), yearly.get(last_full, 0)
        if n > 0 and a0 > 0 and a1 > 0:
            cagr = (a1 / a0) ** (1 / n) - 1
    return {"ttm_dps": ttm, "events": events, "div_cagr_5y": cagr}


def fetch_ticker(sym: str, name: str, today: dt.date) -> dict:
    t = yf.Ticker(sym)
    hist = t.history(period="10d", auto_adjust=False)
    closes = hist["Close"].dropna() if not hist.empty else pd.Series(dtype=float)
    price = num(closes.iloc[-1]) if len(closes) else None
    prev = num(closes.iloc[-2]) if len(closes) > 1 else None
    currency = "KRW" if sym.endswith((".KS", ".KQ")) else "USD"
    try:
        currency = t.fast_info.get("currency") or currency
    except Exception:
        pass
    info = dividend_info(t.dividends, today)
    return {"name": name, "price": price, "prev_close": prev, "currency": currency, **info}


def fx_series(start: dt.date) -> pd.Series:
    h = yf.Ticker("KRW=X").history(start=start.isoformat(), auto_adjust=False)
    s = h["Close"].dropna()
    s.index = [d.date() for d in pd.to_datetime(s.index)]
    return s


def fx_on(series: pd.Series, d: dt.date) -> float | None:
    past = series[[i <= d for i in series.index]]
    return num(past.iloc[-1]) if len(past) else None


def months_paid(start: str, today: dt.date, total: int) -> int:
    s = dt.date.fromisoformat(str(start))
    if today < s:
        return 0
    n = (today.year - s.year) * 12 + (today.month - s.month) + (1 if today.day >= s.day else 0)
    return max(0, min(total, n))


def cash_total(today: dt.date) -> float:
    a = load_yaml("assets.yml")
    total = 0.0
    for c in a.get("cash") or []:
        bal = float(c.get("balance") or 0)
        m, as_of = float(c.get("monthly") or 0), c.get("as_of")
        if m and as_of:  # 매달 pay_day 일에 monthly 원씩 자동 납입
            d0, day = dt.date.fromisoformat(str(as_of)), int(c.get("pay_day") or 25)
            y, mo = d0.year, d0.month
            while True:
                try:
                    d = dt.date(y, mo, min(day, 28) if mo == 2 else min(day, 30) if mo in (4, 6, 9, 11) else day)
                except ValueError:
                    d = dt.date(y, mo, 28)
                if d > d0 and d <= today:
                    bal += m
                elif d > today:
                    break
                mo += 1
                if mo > 12:
                    y, mo = y + 1, 1
        total += bal
    for s in a.get("savings") or []:
        if s.get("balance") not in (None, ""):
            total += float(s["balance"])
        else:
            m = dt.date.fromisoformat(str(s["maturity"]))
            st = dt.date.fromisoformat(str(s["start"]))
            n_total = (m.year - st.year) * 12 + (m.month - st.month)
            total += float(s.get("monthly") or 0) * months_paid(str(s["start"]), today, n_total)
    return total


def auto_buys(fxs: pd.Series, today: dt.date) -> list[dict]:
    """settings.yml 의 auto_buys → 미국 거래일마다 시가·환율로 산 것으로 추정한 기록."""
    st = load_yaml("settings.yml")
    plans = st.get("auto_buys") or []
    # 자동 주문을 잠시 끈 날 (미국 날짜). "2026-12-23" 이면 전 종목, "2026-12-23 VOO" 면 그 종목만
    skip: set[tuple[str, str]] = set()
    for x in st.get("auto_buy_skip") or []:
        parts = str(x).split()
        skip.add((parts[0], parts[1].upper() if len(parts) > 1 else "*"))
    # 토스 매수 알림으로 들어온 실제 매수 (data/buys.csv) — 있으면 추정치 대신 사용
    actual: dict[tuple[str, str], tuple[float, float]] = {}
    bp = DATA / "buys.csv"
    if bp.exists():
        with bp.open(encoding="utf-8") as f:
            for r in csv.DictReader(f):
                try:
                    actual[(r["date"].strip(), r["ticker"].strip().upper())] = (float(r["amount_krw"]), float(r["amount_usd"]))
                except (KeyError, ValueError):
                    pass
    used: set[tuple[str, str]] = set()
    price_cache: dict[str, pd.DataFrame] = {}
    as_of = load_yaml("holdings.yml").get("as_of")
    as_of = dt.date.fromisoformat(str(as_of)) if as_of else None
    rows = []
    for p in plans:
        sym, amt = str(p["ticker"]), float(p.get("amount_krw") or 0)
        start = dt.date.fromisoformat(str(p["start"]))
        end = dt.date.fromisoformat(str(p["end"])) if p.get("end") else today
        if amt <= 0 or start > end:
            continue
        h = yf.Ticker(sym).history(start=start.isoformat(), end=(end + dt.timedelta(days=1)).isoformat(), auto_adjust=False)
        price_cache[sym] = h
        for idx, r in h.iterrows():
            d = pd.Timestamp(idx).date()
            price = num(r.get("Open")) or num(r.get("Close"))
            fx = fx_on(fxs, d)
            if not price or not fx or d < start or d > end:
                continue
            key = (d.isoformat(), sym.upper())
            if key in actual:   # 실제 매수 금액(원·달러)으로 대체
                krw, usd = actual[key]; used.add(key)
                rows.append({"date": d.isoformat(), "ticker": sym, "amount_krw": round(krw), "price_usd": round(price, 4),
                             "fx": round(krw / usd, 2), "shares": round(usd / price, 8), "add": 0 if as_of and d < as_of else 1, "src": "actual"})
                continue
            if (d.isoformat(), "*") in skip or (d.isoformat(), sym.upper()) in skip:
                continue
            rows.append({"date": d.isoformat(), "ticker": sym, "amount_krw": round(amt),
                         "price_usd": round(price, 4), "fx": round(fx, 2), "shares": round(amt * BUY_RATE / fx / price, 8),
                         # 캡처(as_of) 수량에 이미 들어 있는 매수는 0 → 수량에 더하지 않음
                         "add": 0 if as_of and d < as_of else 1, "src": "est"})
    # 계획에 없던 실제 매수도 기록 (그날 시가로 수량 계산)
    for (ds, sym), (krw, usd) in actual.items():
        if (ds, sym) in used:
            continue
        d = dt.date.fromisoformat(ds)
        try:
            h = yf.Ticker(sym).history(start=ds, end=(d + dt.timedelta(days=4)).isoformat(), auto_adjust=False)
            price = num(h["Open"].iloc[0]) if len(h) else None
        except Exception:
            price = None
        if price:
            rows.append({"date": ds, "ticker": sym, "amount_krw": round(krw), "price_usd": round(price, 4), "fx": round(krw / usd, 2),
                         "shares": round(usd / price, 8), "add": 0 if as_of and d < as_of else 1, "src": "actual"})
    rows.sort(key=lambda r: (r["date"], r["ticker"]))
    return rows


def monthly_buys(today: dt.date) -> list[dict]:
    """settings.yml 의 monthly_buys (ISA 등 매달 N일 적립식, 원화 ETF) → 그 달 N일 이후 첫 거래일 종가로 산 것으로 추정."""
    plans = load_yaml("settings.yml").get("monthly_buys") or []
    rows = []
    for p in plans:
        sym, amt, day = str(p["ticker"]), float(p.get("amount_krw") or 0), int(p.get("day") or 1)
        start = dt.date.fromisoformat(str(p["start"]))
        end = dt.date.fromisoformat(str(p["end"])) if p.get("end") else today
        if amt <= 0 or start > end:
            continue
        h = yf.Ticker(sym).history(start=start.isoformat(), end=(end + dt.timedelta(days=1)).isoformat(), auto_adjust=False)
        days = [(pd.Timestamp(i).date(), num(r.get("Close"))) for i, r in h.iterrows()]
        carry = bool(p.get("carry"))   # 남은 돈을 다음 달 매수에 보태는지 (증권사 설정에 따라)
        cash = 0.0
        y, m = start.year, start.month
        while dt.date(y, m, 1) <= end:
            target = dt.date(y, m, min(day, 28 if m == 2 else 30 if m in (4, 6, 9, 11) else 31))
            hit = next(((d, c) for d, c in days if d >= target and d >= start and c), None)
            if hit and hit[0] <= end and hit[0] - target < dt.timedelta(days=7):   # 휴일이면 다음 거래일
                d, c = hit
                budget = amt + (cash if carry else 0)
                n = int(budget // c)   # 국내 ETF 는 1주 단위
                cash = budget - n * c if carry else 0
                if n > 0:
                    rows.append({"date": d.isoformat(), "ticker": sym, "amount_krw": round(n * c), "price_usd": round(c, 2), "fx": 1,
                                 "shares": n, "add": 1, "src": "est", "account": str(p.get("account") or "ISA")})
            y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    return rows


def main() -> None:
    today = dt.datetime.now(KST).date()
    tickers = all_tickers()
    st = load_yaml("settings.yml")
    for p in (st.get("auto_buys") or []) + (st.get("monthly_buys") or []):
        tickers.setdefault(str(p["ticker"]), str(p.get("name") or p["ticker"]))

    out_tickers = {}
    for sym, name in tickers.items():
        try:
            out_tickers[sym] = fetch_ticker(sym, name, today)
            print(f"{sym}: {out_tickers[sym]['price']}")
        except Exception as e:  # 한 종목 실패가 전체를 막지 않도록
            print(f"{sym}: 실패 {e}")

    # 배당 기록 날짜의 환율
    div_dates = []
    p = DATA / "dividends.csv"
    if p.exists():
        with p.open(encoding="utf-8") as f:
            for row in csv.DictReader(f):
                try:
                    div_dates.append(dt.date.fromisoformat(row["date"].strip()))
                except Exception:
                    pass
    ab_starts = [dt.date.fromisoformat(str(p["start"])) for p in load_yaml("settings.yml").get("auto_buys") or []]
    start = min(div_dates + ab_starts + [today]) - dt.timedelta(days=10)
    fxs = fx_series(start)
    fx_now = num(fxs.iloc[-1]) if len(fxs) else None
    fx_by_date = {d.isoformat(): fx_on(fxs, d) for d in div_dates}

    # 기존 값 유지 (이번에 실패한 종목은 이전 값 사용)
    prev_path = DATA / "prices.json"
    if prev_path.exists():
        prev = json.loads(prev_path.read_text(encoding="utf-8"))
        for sym, v in (prev.get("tickers") or {}).items():
            if sym in tickers and (sym not in out_tickers or out_tickers[sym]["price"] is None):
                out_tickers[sym] = v
        if fx_now is None:
            fx_now = prev.get("fx")

    out = {
        "updated": dt.datetime.now(KST).isoformat(timespec="minutes"),
        "fx": fx_now,
        "fx_by_date": fx_by_date,
        "tickers": out_tickers,
    }
    prev_path.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")

    # 자동 매수 기록
    ab = []
    try:
        ab = auto_buys(fxs, today)
    except Exception as e:
        print(f"자동 매수 계산 실패: {e}")
    try:
        ab += monthly_buys(today)
    except Exception as e:
        print(f"월 적립 계산 실패: {e}")
    with (DATA / "autobuys.csv").open("w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=["date", "ticker", "amount_krw", "price_usd", "fx", "shares", "add", "src", "account"], restval="")
        w.writeheader()
        w.writerows(ab)
    extra: dict[str, float] = {}
    for r in ab:
        if not r["add"]:
            continue
        extra[r["ticker"]] = extra.get(r["ticker"], 0.0) + r["shares"]

    # 자산 스냅샷 (물가 방어 차트용)
    stocks = 0.0
    holdings = list(load_yaml("holdings.yml").get("holdings") or [])
    acc = load_yaml("accounts.yml")
    holdings += list(acc.get("pension") or []) + list(acc.get("isa") or [])
    for sym, sh in extra.items():
        holdings.append({"ticker": sym, "shares": sh})
    for h in holdings:
        t = out_tickers.get(str(h["ticker"]))
        if not t or t.get("price") is None:
            continue
        v = float(h.get("shares") or 0) * t["price"]
        stocks += v * (fx_now or 0) if t.get("currency") == "USD" else v
    cash = cash_total(today)

    hp = DATA / "history.csv"
    rows = []
    if hp.exists():
        with hp.open(encoding="utf-8") as f:
            rows = [r for r in csv.DictReader(f) if r["date"] != today.isoformat()]
    rows.append({"date": today.isoformat(), "stocks_krw": round(stocks), "cash_krw": round(cash),
                 "total_krw": round(stocks + cash)})
    with hp.open("w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=["date", "stocks_krw", "cash_krw", "total_krw"])
        w.writeheader()
        w.writerows(rows)
    print(f"환율 {fx_now}, 주식 {stocks:,.0f}원, 현금성 {cash:,.0f}원")


if __name__ == "__main__":
    main()
