-- +goose Up
CREATE TABLE fx_rates (
    rate_date TEXT NOT NULL,
    base_currency TEXT NOT NULL,
    quote_currency TEXT NOT NULL,
    rate_micros INTEGER NOT NULL CHECK (rate_micros > 0),
    source TEXT NOT NULL CHECK (source IN ('cbr', 'ecb')),
    fetched_at INTEGER NOT NULL,
    PRIMARY KEY (rate_date, base_currency, quote_currency, source)
);
CREATE INDEX fx_rates_pair_date_idx ON fx_rates(base_currency, quote_currency, rate_date DESC);

-- +goose Down
DROP INDEX fx_rates_pair_date_idx;
DROP TABLE fx_rates;
