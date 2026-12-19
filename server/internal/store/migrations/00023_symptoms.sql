-- +goose Up
CREATE TABLE symptoms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    recorded_date TEXT NOT NULL,
    odometer_km INTEGER CHECK (odometer_km > 0),
    note TEXT NOT NULL CHECK (length(note) BETWEEN 1 AND 500),
    file_path TEXT UNIQUE,
    content_type TEXT CHECK (content_type IN ('audio/ogg', 'audio/mpeg', 'audio/wav', 'audio/mp4', 'video/mp4')),
    file_digest BLOB,
    idempotency_key TEXT,
    CHECK ((file_path IS NULL) = (content_type IS NULL)),
    UNIQUE (car_id, idempotency_key)
);
CREATE INDEX symptoms_car_date ON symptoms(car_id, recorded_date DESC, id DESC);

-- Replace the mode check without rebuilding the car triggers or losing existing drafts.
ALTER TABLE telegram_chat_state RENAME COLUMN mode TO previous_mode;
ALTER TABLE telegram_chat_state ADD COLUMN mode TEXT NOT NULL DEFAULT 'idle'
    CHECK (mode IN ('idle', 'clarify_expense', 'pending_photo', 'confirm_template', 'symptom'));
UPDATE telegram_chat_state SET mode = previous_mode;
ALTER TABLE telegram_chat_state DROP COLUMN previous_mode;

-- +goose Down
ALTER TABLE telegram_chat_state RENAME COLUMN mode TO previous_mode;
ALTER TABLE telegram_chat_state ADD COLUMN mode TEXT NOT NULL DEFAULT 'idle'
    CHECK (mode IN ('idle', 'clarify_expense', 'pending_photo', 'confirm_template'));
UPDATE telegram_chat_state
SET mode = CASE WHEN previous_mode = 'symptom' THEN 'idle' ELSE previous_mode END,
    draft_json = CASE WHEN previous_mode = 'symptom' THEN '{}' ELSE draft_json END;
ALTER TABLE telegram_chat_state DROP COLUMN previous_mode;
DROP TABLE symptoms;
