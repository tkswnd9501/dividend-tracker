import json, math, datetime as dt
from pathlib import Path
import yfinance as yf

root = Path(__file__).resolve().parents[1] / "data"
path = root / "market.json"
old = json.loads(path.read_text())
symbols = json.loads((root / "tickers.json").read_text())
result = {}
now = dt.datetime.now(dt.timezone.utc).isoformat()
def positive(x):
    x = float(x)
    if not math.isfinite(x) or x <= 0:
        raise ValueError("invalid price")
    return x
for symbol in symbols:
    try:
        t = yf.Ticker(symbol)
        h = t.history(period="1y", auto_adjust=False)
        price = positive(h["Close"].dropna().iloc[-1])
        currency = t.fast_info["currency"]
        if currency not in ("USD", "KRW"):
            raise ValueError("unsupported currency")
        dps = float(h["Dividends"].sum())
        if not math.isfinite(dps) or dps < 0:
            raise ValueError("invalid dividends")
        entry = {"price":price,"currency":currency,"dps":dps,"updated":now,
                 "last_ex":None,"last_amount":None,"next_ex":None,"next_pay":None}
        entry["daily_prices"] = {d.date().isoformat():positive(v) for d,v in h["Close"].dropna().items() if math.isfinite(float(v)) and float(v)>0}
        divs = h["Dividends"]
        divs = divs[divs > 0]
        entry["distribution_history"] = [{"ex_date": d.date().isoformat(), "amount": positive(v)} for d,v in divs.items()]
        if not divs.empty:
            entry["last_ex"] = divs.index[-1].date().isoformat()
            entry["last_amount"] = float(divs.iloc[-1])
        try:
            cal = t.calendar
            def date_field(key):
                val = cal.get(key)
                if isinstance(val, list):
                    val = val[0] if val else None
                return val.isoformat()[:10] if hasattr(val, "isoformat") else None
            if isinstance(cal, dict):
                entry["next_ex"] = date_field("Ex-Dividend Date")
                entry["next_pay"] = date_field("Dividend Date")
        except Exception:
            pass
        result[symbol] = entry
    except Exception:
        print("Unavailable:", symbol, type(__import__("sys").exc_info()[1]).__name__)
        if symbol in old.get("tickers", {}):
            result[symbol] = old["tickers"][symbol]
try:
    fx_hist = yf.Ticker("KRW=X").history(period="1y", auto_adjust=False)["Close"].dropna()
    fx = positive(fx_hist.iloc[-1])
    fx_daily = {d.date().isoformat():positive(v) for d,v in fx_hist.items() if math.isfinite(float(v)) and float(v)>0}
except Exception:
    fx = old.get("fx")
    fx_daily = old.get("fx_daily", {})
if not result:
    raise SystemExit("No quotes available")
if not fx_daily:
    raise SystemExit("Historical FX unavailable; keeping previous market file")
missing = [s for s in symbols if not result.get(s, {}).get("daily_prices")]
if missing:
    raise SystemExit("Historical prices unavailable: " + ", ".join(missing))
print("Historical FX rows:", len(fx_daily))
for s in symbols:
    print(s, "historical price rows:", len(result[s]["daily_prices"]))
path.write_text(json.dumps({"updated":now,"fx":fx,"fx_daily":fx_daily,"tickers":result},indent=2,allow_nan=False)+"\n")
