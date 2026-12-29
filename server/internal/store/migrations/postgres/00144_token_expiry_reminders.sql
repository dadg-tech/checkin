-- +goose Up
ALTER TABLE automation_tokens ADD COLUMN last_used_at BIGINT;

-- +goose Down
ALTER TABLE automation_tokens DROP COLUMN last_used_at;
