-- +goose Up
ALTER TABLE users ADD COLUMN notify_weekly_digest INTEGER NOT NULL DEFAULT 1 CHECK (notify_weekly_digest IN (0, 1));
UPDATE users SET notify_weekly_digest = 0
WHERE notify_due_soon = 0 AND notify_overdue = 0 AND notify_monthly_report = 0
  AND notify_missed_fuel = 0 AND notify_weather = 0;

CREATE TABLE weekly_digest_deliveries (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    week_key TEXT NOT NULL,
    claimed_at INTEGER NOT NULL,
    sent_at TEXT,
    telegram_message_id INTEGER,
    PRIMARY KEY (car_id, week_key)
);

-- +goose StatementBegin
CREATE TRIGGER schedule_weekly_digest_preference_change AFTER UPDATE OF notify_weekly_digest ON users
WHEN OLD.notify_weekly_digest <> NEW.notify_weekly_digest
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id IN (SELECT id FROM cars WHERE user_id = NEW.id AND archived_at IS NULL);
END;
-- +goose StatementEnd

UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
WHERE car_id IN (
    SELECT id FROM cars WHERE archived_at IS NULL AND (
        EXISTS (SELECT 1 FROM expenses WHERE car_id = cars.id)
        OR EXISTS (SELECT 1 FROM odometer_readings WHERE car_id = cars.id)
        OR EXISTS (SELECT 1 FROM maintenance_items WHERE car_id = cars.id)
        OR EXISTS (SELECT 1 FROM insurance_policies WHERE car_id = cars.id)
    )
);

-- +goose Down
DROP TRIGGER schedule_weekly_digest_preference_change;
DROP TABLE weekly_digest_deliveries;
ALTER TABLE users DROP COLUMN notify_weekly_digest;
