-- +goose Up
-- deleted_at stays NULL for active expenses; it keeps the dedup index compatible
-- with the soft-deletion contract shared by other receipt records.
ALTER TABLE expenses ADD COLUMN ofd_fiscal_key TEXT NOT NULL DEFAULT '';
ALTER TABLE expenses ADD COLUMN deleted_at TEXT;
CREATE UNIQUE INDEX expenses_ofd_fiscal_key_idx ON expenses(car_id, ofd_fiscal_key)
    WHERE ofd_fiscal_key <> '' AND deleted_at IS NULL;

-- +goose Down
DROP INDEX expenses_ofd_fiscal_key_idx;
ALTER TABLE expenses DROP COLUMN deleted_at;
ALTER TABLE expenses DROP COLUMN ofd_fiscal_key;
