-- +goose Up
CREATE TABLE car_valuations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    valued_on TEXT NOT NULL,
    amount_kopecks INTEGER NOT NULL CHECK (amount_kopecks > 0),
    source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'market')),
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);
CREATE INDEX car_valuations_car_date_idx ON car_valuations(car_id, valued_on DESC, id DESC);

CREATE TABLE car_financing (
    car_id INTEGER PRIMARY KEY REFERENCES cars(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('loan', 'lease')),
    principal_kopecks INTEGER NOT NULL CHECK (principal_kopecks > 0),
    annual_rate_bps INTEGER NOT NULL CHECK (annual_rate_bps BETWEEN 0 AND 10000),
    term_months INTEGER NOT NULL CHECK (term_months BETWEEN 1 AND 600),
    start_date TEXT NOT NULL,
    schedule_type TEXT NOT NULL CHECK (schedule_type IN ('annuity', 'differentiated')),
    extra_payments_json TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL
);

-- +goose Down
DROP TABLE car_financing;
DROP INDEX car_valuations_car_date_idx;
DROP TABLE car_valuations;
