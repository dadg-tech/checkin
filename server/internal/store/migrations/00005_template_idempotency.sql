-- +goose Up
ALTER TABLE expense_templates ADD COLUMN idempotency_key TEXT;
CREATE UNIQUE INDEX expense_templates_idempotency_key ON expense_templates(idempotency_key);

-- +goose Down
DROP INDEX expense_templates_idempotency_key;
ALTER TABLE expense_templates DROP COLUMN idempotency_key;
