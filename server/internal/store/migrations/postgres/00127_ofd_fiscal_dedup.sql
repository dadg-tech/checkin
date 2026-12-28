-- +goose Up
ALTER TABLE expenses ADD COLUMN ofd_fiscal_key TEXT NOT NULL DEFAULT '';
CREATE UNIQUE INDEX expenses_ofd_fiscal_key_idx ON expenses(car_id, ofd_fiscal_key)
    WHERE ofd_fiscal_key <> '';

-- +goose Down
DROP INDEX expenses_ofd_fiscal_key_idx;
ALTER TABLE expenses DROP COLUMN ofd_fiscal_key;
