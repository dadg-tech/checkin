-- +goose Up
CREATE TABLE maintenance_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK (kind IN ('service', 'document')),
    title TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    interval_months INTEGER CHECK (interval_months BETWEEN 1 AND 120),
    interval_km INTEGER CHECK (interval_km BETWEEN 100 AND 500000),
    last_done_date TEXT,
    last_done_odometer_km INTEGER CHECK (last_done_odometer_km > 0),
    due_date TEXT,
    due_odometer_km INTEGER CHECK (due_odometer_km > 0),
    remind_days_before INTEGER NOT NULL CHECK (remind_days_before BETWEEN 0 AND 365),
    remind_km_before INTEGER NOT NULL CHECK (remind_km_before BETWEEN 0 AND 50000),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE car_issues (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    severity TEXT NOT NULL CHECK (severity IN ('low', 'medium', 'high')),
    status TEXT NOT NULL CHECK (status IN ('open', 'resolved')),
    reported_date TEXT NOT NULL,
    reported_odometer_km INTEGER CHECK (reported_odometer_km > 0),
    maintenance_item_id INTEGER REFERENCES maintenance_items(id) ON DELETE SET NULL,
    resolved_at TEXT,
    resolved_log_id INTEGER REFERENCES service_logs(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE service_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK (kind IN ('service', 'repair', 'document')),
    title TEXT NOT NULL,
    done_date TEXT NOT NULL,
    odometer_km INTEGER CHECK (odometer_km > 0),
    amount_kopecks INTEGER CHECK (amount_kopecks > 0),
    comment TEXT NOT NULL DEFAULT '',
    maintenance_item_id INTEGER REFERENCES maintenance_items(id) ON DELETE SET NULL,
    issue_id INTEGER REFERENCES car_issues(id) ON DELETE SET NULL,
    expense_id INTEGER UNIQUE REFERENCES expenses(id) ON DELETE SET NULL,
    idempotency_key TEXT UNIQUE,
    idempotency_scope TEXT,
    idempotency_response BLOB,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX service_logs_date_idx ON service_logs(done_date DESC, id DESC);

ALTER TABLE odometer_readings RENAME TO odometer_readings_stage2;
CREATE TABLE odometer_readings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    odometer_km INTEGER NOT NULL CHECK (odometer_km > 0),
    recorded_date TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('manual', 'expense', 'service')),
    expense_id INTEGER UNIQUE REFERENCES expenses(id) ON DELETE CASCADE,
    service_log_id INTEGER UNIQUE REFERENCES service_logs(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL
);
INSERT INTO odometer_readings (id, odometer_km, recorded_date, source, expense_id, created_at)
SELECT id, odometer_km, recorded_date, source, expense_id, created_at FROM odometer_readings_stage2;
DELETE FROM sqlite_sequence WHERE name = 'odometer_readings';
UPDATE sqlite_sequence SET name = 'odometer_readings' WHERE name = 'odometer_readings_stage2';
DROP TABLE odometer_readings_stage2;
CREATE INDEX odometer_readings_latest_idx ON odometer_readings(recorded_date DESC, odometer_km DESC, id DESC);

CREATE TABLE reminder_deliveries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    maintenance_item_id INTEGER NOT NULL REFERENCES maintenance_items(id) ON DELETE CASCADE,
    stage TEXT NOT NULL CHECK (stage IN ('due_soon', 'overdue')),
    dedup_key TEXT NOT NULL UNIQUE,
    due_date TEXT,
    due_odometer_km INTEGER,
    telegram_message_id INTEGER,
    sent_at TEXT NOT NULL
);

-- +goose Down
ALTER TABLE odometer_readings RENAME TO odometer_readings_stage3;
CREATE TABLE odometer_readings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    odometer_km INTEGER NOT NULL CHECK (odometer_km > 0),
    recorded_date TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('manual', 'expense')),
    expense_id INTEGER UNIQUE REFERENCES expenses(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL
);
INSERT INTO odometer_readings (id, odometer_km, recorded_date, source, expense_id, created_at)
SELECT id, odometer_km, recorded_date, source, expense_id, created_at
FROM odometer_readings_stage3 WHERE source IN ('manual', 'expense');
DELETE FROM sqlite_sequence WHERE name = 'odometer_readings';
UPDATE sqlite_sequence SET name = 'odometer_readings' WHERE name = 'odometer_readings_stage3';
DROP TABLE odometer_readings_stage3;
DROP TABLE reminder_deliveries;
DROP TABLE service_logs;
DROP TABLE car_issues;
DROP TABLE maintenance_items;
CREATE INDEX odometer_readings_latest_idx ON odometer_readings(recorded_date DESC, odometer_km DESC, id DESC);

WITH latest AS (
    SELECT odometer_km, recorded_date FROM odometer_readings
    ORDER BY recorded_date DESC, odometer_km DESC, id DESC LIMIT 1
)
UPDATE cars
SET odometer_km = COALESCE((SELECT odometer_km FROM latest), 0),
    odometer_updated_at = (SELECT recorded_date FROM latest)
WHERE id = 1;
