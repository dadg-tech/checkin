-- +goose Up
CREATE TABLE inspection_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    checklist TEXT NOT NULL CHECK (json_valid(checklist)),
    idempotency_key TEXT NOT NULL,
    UNIQUE (car_id, idempotency_key)
);

-- The template ID and report are immutable snapshots, including after template deletion.
CREATE TABLE inspections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    source_template_id INTEGER NOT NULL,
    inspection_date TEXT NOT NULL,
    odometer_km INTEGER CHECK (odometer_km > 0),
    report TEXT NOT NULL CHECK (json_valid(report)),
    idempotency_key TEXT NOT NULL,
    UNIQUE (car_id, idempotency_key)
);
CREATE INDEX inspections_history ON inspections(car_id, id DESC);

ALTER TABLE car_issues ADD COLUMN inspection_item_key TEXT;
CREATE UNIQUE INDEX car_issues_open_inspection_item ON car_issues(car_id, inspection_item_key)
    WHERE inspection_item_key IS NOT NULL AND status = 'open';

-- +goose Down
DROP INDEX car_issues_open_inspection_item;
ALTER TABLE car_issues DROP COLUMN inspection_item_key;
DROP TABLE inspections;
DROP TABLE inspection_templates;
