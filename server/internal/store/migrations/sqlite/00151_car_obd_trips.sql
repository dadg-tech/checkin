-- +goose Up
CREATE TABLE car_obd_trips (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    external_id TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    duration_seconds REAL NOT NULL DEFAULT 0,
    vin TEXT NOT NULL DEFAULT '',
    adapter_name TEXT NOT NULL DEFAULT '',
    is_auto_detected INTEGER NOT NULL DEFAULT 0 CHECK (is_auto_detected IN (0, 1)),
    sample_count INTEGER NOT NULL DEFAULT 0,
    dtc_count INTEGER NOT NULL DEFAULT 0,
    max_rpm REAL,
    max_speed_kmh INTEGER,
    max_coolant_c INTEGER,
    min_coolant_c INTEGER,
    avg_voltage REAL,
    odometer_km INTEGER,
    payload_gzip BLOB NOT NULL,
    telemetry_event_id INTEGER REFERENCES car_telemetry_events(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX car_obd_trips_external_id_idx ON car_obd_trips(car_id, external_id);
CREATE INDEX car_obd_trips_started_idx ON car_obd_trips(car_id, started_at DESC, id DESC);

-- +goose Down
DROP INDEX car_obd_trips_started_idx;
DROP INDEX car_obd_trips_external_id_idx;
DROP TABLE car_obd_trips;
