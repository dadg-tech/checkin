-- +goose Up
ALTER TABLE users ADD COLUMN notify_due_soon INTEGER NOT NULL DEFAULT 1 CHECK (notify_due_soon IN (0, 1));
ALTER TABLE users ADD COLUMN notify_overdue INTEGER NOT NULL DEFAULT 1 CHECK (notify_overdue IN (0, 1));

-- +goose Down
ALTER TABLE users DROP COLUMN notify_overdue;
ALTER TABLE users DROP COLUMN notify_due_soon;
