-- +goose Up
ALTER TABLE cars ADD COLUMN vin TEXT NOT NULL DEFAULT '';

CREATE TABLE car_passport_items (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK (position >= 0),
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (car_id, position)
);

-- +goose Down
DROP TABLE car_passport_items;
ALTER TABLE cars DROP COLUMN vin;
