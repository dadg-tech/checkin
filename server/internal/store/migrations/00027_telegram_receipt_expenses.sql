-- +goose Up
ALTER TABLE telegram_intake_batches
    ADD COLUMN additional_expense_ids TEXT NOT NULL DEFAULT '[]';

-- +goose Down
ALTER TABLE telegram_intake_batches DROP COLUMN additional_expense_ids;
