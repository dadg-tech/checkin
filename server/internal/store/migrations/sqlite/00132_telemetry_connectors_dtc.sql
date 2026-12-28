-- +goose Up
CREATE TABLE telemetry_connectors (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    provider TEXT NOT NULL CHECK (provider IN ('starline', 'pandora', 'wican', 'obd2')),
    label TEXT NOT NULL DEFAULT '',
    config_encrypted TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    last_sync_at TEXT,
    last_error TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX telemetry_connectors_car_idx ON telemetry_connectors(car_id, id DESC);

CREATE TABLE dtc_symptom_drafts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    dtc_code TEXT NOT NULL,
    title TEXT NOT NULL,
    severity TEXT NOT NULL CHECK (severity IN ('low', 'medium', 'high')),
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'promoted', 'dismissed')),
    symptom_id INTEGER REFERENCES symptoms(id) ON DELETE SET NULL,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    UNIQUE (car_id, dtc_code)
);
CREATE INDEX dtc_symptom_drafts_car_status_idx ON dtc_symptom_drafts(car_id, status, last_seen_at DESC);

ALTER TABLE car_telemetry_events ADD COLUMN soc_pct REAL;
ALTER TABLE car_telemetry_events ADD COLUMN soh_pct REAL;

-- +goose Down
ALTER TABLE car_telemetry_events DROP COLUMN soh_pct;
ALTER TABLE car_telemetry_events DROP COLUMN soc_pct;
DROP INDEX dtc_symptom_drafts_car_status_idx;
DROP TABLE dtc_symptom_drafts;
DROP INDEX telemetry_connectors_car_idx;
DROP TABLE telemetry_connectors;
