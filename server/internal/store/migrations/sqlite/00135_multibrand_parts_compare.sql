-- +goose Up
CREATE TABLE part_price_quotes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    part_plan_id TEXT CHECK (part_plan_id IS NULL OR length(part_plan_id) <= 80),
    oem_number TEXT NOT NULL CHECK (length(oem_number) BETWEEN 1 AND 80),
    brand TEXT NOT NULL DEFAULT '' CHECK (length(brand) <= 80),
    part_number TEXT NOT NULL CHECK (length(part_number) BETWEEN 1 AND 80),
    kind TEXT NOT NULL CHECK (kind IN ('oem', 'aftermarket')),
    seller TEXT NOT NULL DEFAULT '' CHECK (length(seller) <= 120),
    price_kopecks INTEGER NOT NULL CHECK (price_kopecks BETWEEN 1 AND 10000000000),
    currency TEXT NOT NULL CHECK (length(currency) = 3),
    url TEXT NOT NULL DEFAULT '' CHECK (length(url) <= 2048),
    quoted_on TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX part_price_quotes_car_oem_idx ON part_price_quotes(car_id, oem_number, quoted_on DESC, id DESC);

CREATE TABLE part_cross_refs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    oem_number TEXT NOT NULL CHECK (length(oem_number) BETWEEN 1 AND 80),
    analog_brand TEXT NOT NULL CHECK (length(analog_brand) BETWEEN 1 AND 80),
    analog_number TEXT NOT NULL CHECK (length(analog_number) BETWEEN 1 AND 80),
    note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 500),
    created_at TEXT NOT NULL,
    UNIQUE (car_id, oem_number, analog_brand, analog_number)
);
CREATE INDEX part_cross_refs_car_oem_idx ON part_cross_refs(car_id, oem_number, id);

-- +goose Down
DROP INDEX part_cross_refs_car_oem_idx;
DROP TABLE part_cross_refs;
DROP INDEX part_price_quotes_car_oem_idx;
DROP TABLE part_price_quotes;
