-- +goose Up
ALTER TABLE cars ADD COLUMN studio_lights_json TEXT;

-- +goose Down
ALTER TABLE cars DROP COLUMN studio_lights_json;
