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
        result[symbol] = {"price":price,"currency":currency,"dps":dps,"updated":now}
    except Exception:
        print("Unavailable:", symbol)
        if symbol in old.get("tickers", {}):
            result[symbol] = old["tickers"][symbol]
try:
    fx = positive(yf.Ticker("KRW=X").history(period="5d", auto_adjust=False)["Close"].dropna().iloc[-1])
except Exception:
    fx = old.get("fx")
if not result:
    raise SystemExit("No quotes available")
path.write_text(json.dumps({"updated":now,"fx":fx,"tickers":result},indent=2,allow_nan=False)+"\n")
