-- +goose Up
ALTER TABLE calendar_feeds ADD COLUMN include_tax INTEGER NOT NULL DEFAULT 1 CHECK (include_tax IN (0, 1));

-- +goose Down
ALTER TABLE calendar_feeds DROP COLUMN include_tax;
