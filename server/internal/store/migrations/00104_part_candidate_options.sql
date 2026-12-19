-- +goose Up
ALTER TABLE part_candidates ADD COLUMN amount_kopecks INTEGER CHECK (amount_kopecks BETWEEN 1 AND 10000000000);
ALTER TABLE part_candidates ADD COLUMN tier TEXT NOT NULL DEFAULT '' CHECK (tier IN ('', 'oem', 'brand', 'analog'));

-- +goose Down
ALTER TABLE part_candidates DROP COLUMN tier;
ALTER TABLE part_candidates DROP COLUMN amount_kopecks;
