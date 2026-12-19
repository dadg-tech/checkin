-- +goose Up
ALTER TABLE cars ADD COLUMN passport_engine TEXT NOT NULL DEFAULT '';
ALTER TABLE cars ADD COLUMN passport_engine_number TEXT NOT NULL DEFAULT '';
ALTER TABLE cars ADD COLUMN passport_trim TEXT NOT NULL DEFAULT '';
ALTER TABLE cars ADD COLUMN passport_color TEXT NOT NULL DEFAULT '';
ALTER TABLE cars ADD COLUMN passport_production_date TEXT NOT NULL DEFAULT '';
ALTER TABLE cars ADD COLUMN passport_country TEXT NOT NULL DEFAULT '';
ALTER TABLE cars ADD COLUMN ownership_purchase_date TEXT NOT NULL DEFAULT '';
ALTER TABLE cars ADD COLUMN ownership_purchase_price_kopecks INTEGER CHECK (ownership_purchase_price_kopecks IS NULL OR ownership_purchase_price_kopecks > 0);
ALTER TABLE cars ADD COLUMN ownership_initial_odometer_km INTEGER CHECK (ownership_initial_odometer_km IS NULL OR (ownership_initial_odometer_km BETWEEN 0 AND 9999999));
ALTER TABLE cars ADD COLUMN ownership_received_date TEXT NOT NULL DEFAULT '';

CREATE TABLE insurance_policies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    company TEXT NOT NULL CHECK (length(company) BETWEEN 1 AND 120),
    policy_number TEXT NOT NULL CHECK (length(policy_number) BETWEEN 1 AND 80),
    kind TEXT NOT NULL CHECK (kind IN ('osago', 'kasko', 'other')),
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    premium_kopecks INTEGER CHECK (premium_kopecks IS NULL OR premium_kopecks > 0),
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (car_id, id)
);
CREATE INDEX insurance_policies_car ON insurance_policies(car_id, end_date DESC, id DESC);

-- +goose Down
DROP INDEX insurance_policies_car;
DROP TABLE insurance_policies;
ALTER TABLE cars DROP COLUMN ownership_received_date;
ALTER TABLE cars DROP COLUMN ownership_initial_odometer_km;
ALTER TABLE cars DROP COLUMN ownership_purchase_price_kopecks;
ALTER TABLE cars DROP COLUMN ownership_purchase_date;
ALTER TABLE cars DROP COLUMN passport_country;
ALTER TABLE cars DROP COLUMN passport_production_date;
ALTER TABLE cars DROP COLUMN passport_color;
ALTER TABLE cars DROP COLUMN passport_trim;
ALTER TABLE cars DROP COLUMN passport_engine_number;
ALTER TABLE cars DROP COLUMN passport_engine;
