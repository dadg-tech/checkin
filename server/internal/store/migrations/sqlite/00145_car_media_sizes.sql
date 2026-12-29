-- +goose Up
ALTER TABLE cars ADD COLUMN photo_size_bytes INTEGER CHECK (photo_size_bytes >= 0);
ALTER TABLE symptoms ADD COLUMN file_size_bytes INTEGER CHECK (file_size_bytes >= 0);

-- +goose Down
ALTER TABLE symptoms DROP COLUMN file_size_bytes;
ALTER TABLE cars DROP COLUMN photo_size_bytes;
