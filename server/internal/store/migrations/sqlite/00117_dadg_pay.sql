-- +goose Up
ALTER TABLE dadg_identities ADD COLUMN pay_revision INTEGER NOT NULL DEFAULT -1;
ALTER TABLE dadg_identities ADD COLUMN pay_observed_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE dadg_identities ADD COLUMN pay_valid_until INTEGER NOT NULL DEFAULT 0;

ALTER TABLE dadg_identities ADD COLUMN pay_premium BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE dadg_identities ADD COLUMN pay_max_cars INTEGER NOT NULL DEFAULT 0;
ALTER TABLE dadg_identities ADD COLUMN pay_analytics BOOLEAN NOT NULL DEFAULT FALSE;

-- +goose Down
ALTER TABLE dadg_identities DROP COLUMN pay_analytics;
ALTER TABLE dadg_identities DROP COLUMN pay_max_cars;
ALTER TABLE dadg_identities DROP COLUMN pay_premium;
ALTER TABLE dadg_identities DROP COLUMN pay_valid_until;
ALTER TABLE dadg_identities DROP COLUMN pay_observed_at;
ALTER TABLE dadg_identities DROP COLUMN pay_revision;
