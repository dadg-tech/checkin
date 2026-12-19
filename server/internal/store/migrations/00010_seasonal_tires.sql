-- +goose Up
CREATE TABLE tire_sets (
    season TEXT PRIMARY KEY CHECK (season IN ('summer', 'winter')),
    model TEXT NOT NULL DEFAULT '',
    size TEXT NOT NULL DEFAULT '',
    purchase_date TEXT,
    storage_location TEXT NOT NULL DEFAULT ''
) WITHOUT ROWID;

INSERT INTO tire_sets (season) VALUES ('summer'), ('winter');

CREATE TABLE tire_changeovers (
    id INTEGER PRIMARY KEY,
    season TEXT NOT NULL REFERENCES tire_sets(season),
    date TEXT NOT NULL,
    odometer_km INTEGER NOT NULL CHECK (odometer_km BETWEEN 1 AND 9999999),
    UNIQUE (date, odometer_km)
);

-- +goose Down
DROP TABLE tire_changeovers;
DROP TABLE tire_sets;
