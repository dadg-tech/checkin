-- +goose Up
CREATE TABLE reminder_outbox (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    dedup_key TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pending','sending','uncertain','sent')),
    attempt TEXT NOT NULL,
    mileage_for TEXT,
    updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
    telegram_message_id INTEGER,
    PRIMARY KEY (car_id, dedup_key)
);

-- +goose Down
DROP TABLE reminder_outbox;
