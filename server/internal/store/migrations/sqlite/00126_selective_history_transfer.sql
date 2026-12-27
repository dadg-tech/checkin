-- +goose Up
ALTER TABLE history_transfers ADD COLUMN recipient_id BIGINT REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE history_transfers ADD COLUMN selection TEXT;
ALTER TABLE odometer_readings ADD COLUMN handover_capture_source TEXT
    CHECK (handover_capture_source IS NULL OR (handover_capture_source = 'home_assistant' AND source = 'manual'));

-- +goose Down
ALTER TABLE odometer_readings DROP COLUMN handover_capture_source;
DELETE FROM history_transfers WHERE recipient_id IS NOT NULL;
ALTER TABLE history_transfers DROP COLUMN selection;
ALTER TABLE history_transfers DROP COLUMN recipient_id;
