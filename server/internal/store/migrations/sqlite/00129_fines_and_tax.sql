-- +goose Up
CREATE TABLE car_fines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('fine', 'toll')),
    uin TEXT NOT NULL DEFAULT '',
    amount_kopecks INTEGER NOT NULL CHECK (amount_kopecks > 0),
    discount_amount_kopecks INTEGER CHECK (discount_amount_kopecks IS NULL OR (discount_amount_kopecks > 0 AND discount_amount_kopecks <= amount_kopecks)),
    discount_until TEXT,
    issued_on TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid', 'paid', 'dismissed')),
    paid_expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK ((discount_amount_kopecks IS NULL) = (discount_until IS NULL))
);
CREATE INDEX car_fines_car_idx ON car_fines(car_id, status, issued_on DESC, id DESC);
CREATE UNIQUE INDEX car_fines_paid_expense_idx ON car_fines(paid_expense_id) WHERE paid_expense_id IS NOT NULL;

CREATE TABLE car_tax_profiles (
    car_id INTEGER PRIMARY KEY REFERENCES cars(id) ON DELETE CASCADE,
    region_code TEXT NOT NULL CHECK (region_code <> ''),
    horsepower INTEGER NOT NULL CHECK (horsepower BETWEEN 30 AND 1500),
    luxury_coeff REAL NOT NULL DEFAULT 1 CHECK (luxury_coeff > 0 AND luxury_coeff <= 10),
    ownership_months INTEGER NOT NULL DEFAULT 12 CHECK (ownership_months BETWEEN 1 AND 12),
    kbm_class INTEGER NOT NULL DEFAULT 3 CHECK (kbm_class BETWEEN 1 AND 13),
    estimated_tax_kopecks INTEGER NOT NULL CHECK (estimated_tax_kopecks >= 0),
    updated_at TEXT NOT NULL
);

-- +goose Down
DROP TABLE car_tax_profiles;
DROP TABLE car_fines;
