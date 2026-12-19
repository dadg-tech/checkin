-- +goose Up
ALTER TABLE cars ADD COLUMN body_code TEXT NOT NULL DEFAULT '';
ALTER TABLE cars ADD COLUMN cover_catalog_id TEXT NOT NULL DEFAULT '_default__neutral-studio';
ALTER TABLE cars ADD COLUMN cover_source TEXT NOT NULL DEFAULT 'default' CHECK (cover_source IN ('catalog', 'custom', 'default'));
ALTER TABLE cars ADD COLUMN cover_pinned INTEGER NOT NULL DEFAULT 0 CHECK (cover_pinned IN (0, 1));

UPDATE cars
SET cover_source = 'custom'
WHERE photo_path IS NOT NULL AND photo_path <> '';

-- +goose Down
ALTER TABLE cars DROP COLUMN cover_pinned;
ALTER TABLE cars DROP COLUMN cover_source;
ALTER TABLE cars DROP COLUMN cover_catalog_id;
ALTER TABLE cars DROP COLUMN body_code;
