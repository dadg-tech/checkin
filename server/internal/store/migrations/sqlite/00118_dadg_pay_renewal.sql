-- +goose Up
ALTER TABLE dadg_identities ADD COLUMN pay_refresh_after INTEGER NOT NULL DEFAULT 0;

-- +goose Down
ALTER TABLE dadg_identities DROP COLUMN pay_refresh_after;
