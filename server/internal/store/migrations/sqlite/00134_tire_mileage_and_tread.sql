-- +goose Up
-- storage_location already exists on tire_sets from the baseline schema.
ALTER TABLE tire_sets ADD COLUMN tracked_km INTEGER NOT NULL DEFAULT 0 CHECK (tracked_km >= 0);
ALTER TABLE tire_sets ADD COLUMN last_odometer_km INTEGER CHECK (last_odometer_km IS NULL OR last_odometer_km >= 0);
ALTER TABLE tire_sets ADD COLUMN rotation_interval_km INTEGER DEFAULT 10000 CHECK (rotation_interval_km IS NULL OR rotation_interval_km >= 0);
ALTER TABLE tire_sets ADD COLUMN last_rotation_km INTEGER CHECK (last_rotation_km IS NULL OR last_rotation_km >= 0);
ALTER TABLE tire_sets ADD COLUMN last_rotation_tracked_km INTEGER CHECK (last_rotation_tracked_km IS NULL OR last_rotation_tracked_km >= 0);

-- Backfill the active (latest changeover) tire set from its recorded odometer.
UPDATE tire_sets SET last_odometer_km = (
    SELECT tc.odometer_km FROM tire_changeovers tc
    WHERE tc.car_id = tire_sets.car_id
    ORDER BY tc.date DESC, tc.odometer_km DESC
    LIMIT 1
)
WHERE last_odometer_km IS NULL
  AND season = (
    SELECT tc.season FROM tire_changeovers tc
    WHERE tc.car_id = tire_sets.car_id
    ORDER BY tc.date DESC, tc.odometer_km DESC
    LIMIT 1
);

-- Cars without any changeover history start both seeded sets at the car odometer.
UPDATE tire_sets SET last_odometer_km = (
    SELECT c.odometer_km FROM cars c WHERE c.id = tire_sets.car_id
)
WHERE last_odometer_km IS NULL
  AND NOT EXISTS (SELECT 1 FROM tire_changeovers tc WHERE tc.car_id = tire_sets.car_id);

CREATE TABLE tire_tread_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    tire_set_id TEXT NOT NULL CHECK (tire_set_id IN ('summer', 'winter')),
    measured_on TEXT NOT NULL,
    fl_mm_tenths INTEGER NOT NULL CHECK (fl_mm_tenths BETWEEN 0 AND 300),
    fr_mm_tenths INTEGER NOT NULL CHECK (fr_mm_tenths BETWEEN 0 AND 300),
    rl_mm_tenths INTEGER NOT NULL CHECK (rl_mm_tenths BETWEEN 0 AND 300),
    rr_mm_tenths INTEGER NOT NULL CHECK (rr_mm_tenths BETWEEN 0 AND 300),
    odometer_km INTEGER NOT NULL CHECK (odometer_km BETWEEN 1 AND 9999999),
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    FOREIGN KEY (car_id, tire_set_id) REFERENCES tire_sets(car_id, season) ON DELETE CASCADE
);
CREATE INDEX tire_tread_logs_car_set_date_idx ON tire_tread_logs(car_id, tire_set_id, measured_on DESC, id DESC);

-- +goose Down
DROP INDEX tire_tread_logs_car_set_date_idx;
DROP TABLE tire_tread_logs;
ALTER TABLE tire_sets DROP COLUMN last_rotation_tracked_km;
ALTER TABLE tire_sets DROP COLUMN last_rotation_km;
ALTER TABLE tire_sets DROP COLUMN rotation_interval_km;
ALTER TABLE tire_sets DROP COLUMN last_odometer_km;
ALTER TABLE tire_sets DROP COLUMN tracked_km;
