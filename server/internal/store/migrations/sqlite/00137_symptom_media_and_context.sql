-- +goose Up
-- odometer_km already exists on symptoms from 00110_init.sql and stays nullable.
ALTER TABLE symptoms ADD COLUMN ambient_temp_c INTEGER;
ALTER TABLE symptoms ADD COLUMN driving_conditions_json TEXT NOT NULL DEFAULT '[]';

CREATE TABLE symptom_attachments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    symptom_id INTEGER NOT NULL REFERENCES symptoms(id) ON DELETE CASCADE,
    media_kind TEXT NOT NULL CHECK (media_kind IN ('audio', 'video', 'photo')),
    file_path TEXT NOT NULL UNIQUE,
    content_type TEXT NOT NULL CHECK (content_type IN (
        'audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/webm', 'audio/wav',
        'video/mp4', 'video/webm', 'video/quicktime',
        'image/jpeg', 'image/png', 'image/webp'
    )),
    file_digest BLOB NOT NULL CHECK (length(file_digest) = 32),
    duration_sec REAL CHECK (duration_sec IS NULL OR duration_sec >= 0),
    size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
    created_at TEXT NOT NULL
);
CREATE INDEX symptom_attachments_symptom_idx ON symptom_attachments(car_id, symptom_id, created_at, id);

-- +goose Down
DROP INDEX symptom_attachments_symptom_idx;
DROP TABLE symptom_attachments;
ALTER TABLE symptoms DROP COLUMN driving_conditions_json;
ALTER TABLE symptoms DROP COLUMN ambient_temp_c;
