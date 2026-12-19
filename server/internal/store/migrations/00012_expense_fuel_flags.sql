-- +goose Up
ALTER TABLE expenses ADD COLUMN is_full_tank INTEGER NOT NULL DEFAULT 1 CHECK (is_full_tank IN (0, 1));
ALTER TABLE expenses ADD COLUMN missed_previous INTEGER NOT NULL DEFAULT 0 CHECK (missed_previous IN (0, 1));
CREATE INDEX expenses_fuel_date_idx ON expenses(entry_date, id) WHERE category = 'fuel';

-- +goose Down
DROP INDEX expenses_fuel_date_idx;
ALTER TABLE expenses DROP COLUMN missed_previous;
ALTER TABLE expenses DROP COLUMN is_full_tank;
