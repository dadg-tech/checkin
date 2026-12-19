-- +goose Up
ALTER TABLE users ADD COLUMN notify_missed_fuel INTEGER NOT NULL DEFAULT 1 CHECK (notify_missed_fuel IN (0, 1));
UPDATE users SET notify_missed_fuel = 0
WHERE notify_due_soon = 0 AND notify_overdue = 0 AND notify_monthly_report = 0;

CREATE TABLE missed_fuel_reminders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    car_id INTEGER NOT NULL,
    claimed_at INTEGER NOT NULL,
    telegram_message_id INTEGER,
    entry_date TEXT NOT NULL,
    amount_kopecks INTEGER NOT NULL CHECK (amount_kopecks > 0),
    -- Keep the decision even if the user deletes either expense later.
    last_fuel_id INTEGER NOT NULL,
    last_fuel_updated_at TEXT NOT NULL,
    saved_expense_id INTEGER,
    dismissed_until INTEGER,
    CHECK (saved_expense_id IS NULL OR dismissed_until IS NULL),
    FOREIGN KEY (user_id, car_id) REFERENCES cars(user_id, id) ON DELETE CASCADE
);
CREATE INDEX missed_fuel_user_time ON missed_fuel_reminders(user_id, claimed_at);
CREATE INDEX missed_fuel_car ON missed_fuel_reminders(car_id, id);

-- +goose Down
DROP TABLE missed_fuel_reminders;
ALTER TABLE users DROP COLUMN notify_missed_fuel;
