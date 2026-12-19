-- +goose Up
CREATE TABLE car_telemetry_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    source TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    odometer_km INTEGER,
    battery_v REAL,
    fuel_pct REAL,
    dtc_codes TEXT NOT NULL,
    external_id TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL
);

CREATE UNIQUE INDEX car_telemetry_external_id_idx
    ON car_telemetry_events(car_id, source, external_id) WHERE external_id != '';

CREATE INDEX car_telemetry_latest_idx
    ON car_telemetry_events(car_id, observed_at DESC, id DESC);

-- +goose Down
DROP TABLE car_telemetry_events;
