-- +goose Up
ALTER TABLE trips ADD COLUMN split_json TEXT NOT NULL DEFAULT '{"participants":[],"payments":[]}';

-- +goose Down
ALTER TABLE trips DROP COLUMN split_json;
