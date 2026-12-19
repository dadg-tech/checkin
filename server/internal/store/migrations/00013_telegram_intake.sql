-- +goose Up
CREATE TABLE telegram_intake_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id INTEGER NOT NULL,
    expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
    attachment_id INTEGER REFERENCES attachments(id) ON DELETE SET NULL,
    reading_id INTEGER REFERENCES odometer_readings(id) ON DELETE SET NULL,
    service_log_ids TEXT NOT NULL DEFAULT '[]',
    maintenance_snapshots TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
);
CREATE INDEX telegram_intake_batches_chat_idx ON telegram_intake_batches(chat_id, id DESC);

ALTER TABLE telegram_chat_state
    ADD COLUMN last_intake_batch_id INTEGER REFERENCES telegram_intake_batches(id) ON DELETE SET NULL;

-- +goose Down
ALTER TABLE telegram_chat_state DROP COLUMN last_intake_batch_id;
DROP TABLE telegram_intake_batches;
