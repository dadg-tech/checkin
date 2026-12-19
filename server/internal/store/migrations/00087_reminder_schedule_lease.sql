-- +goose Up
ALTER TABLE reminder_schedule ADD COLUMN lease_token TEXT;
ALTER TABLE reminder_schedule ADD COLUMN lease_until INTEGER NOT NULL DEFAULT 0;

-- +goose Down
ALTER TABLE reminder_schedule DROP COLUMN lease_until;
ALTER TABLE reminder_schedule DROP COLUMN lease_token;
