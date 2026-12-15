CREATE TABLE accounts (id INTEGER PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL CHECK(type IN ('general','isa','pension','cash')), currency TEXT NOT NULL);
CREATE TABLE instruments (id INTEGER PRIMARY KEY, symbol TEXT NOT NULL, exchange TEXT NOT NULL, currency TEXT NOT NULL, UNIQUE(symbol,exchange));
CREATE TABLE trades (id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id), instrument_id INTEGER NOT NULL REFERENCES instruments(id), side TEXT NOT NULL CHECK(side IN ('buy','sell')), quantity_decimal TEXT NOT NULL, unit_price_decimal TEXT NOT NULL, currency TEXT NOT NULL, traded_at TEXT NOT NULL);
CREATE TABLE dividends (id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id), instrument_id INTEGER NOT NULL REFERENCES instruments(id), net_amount_minor INTEGER NOT NULL CHECK(net_amount_minor>=0), currency TEXT NOT NULL, paid_on TEXT NOT NULL);
CREATE INDEX trades_date ON trades(traded_at);
CREATE INDEX dividends_date ON dividends(paid_on);
