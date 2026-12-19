-- +goose Up
CREATE TABLE scheduled_reminders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    remind_on TEXT NOT NULL,
    created_at TEXT NOT NULL,
    sent_at TEXT
);
CREATE INDEX scheduled_reminders_pending ON scheduled_reminders(car_id, remind_on) WHERE sent_at IS NULL;

CREATE TABLE reminder_snoozes (
    car_id INTEGER NOT NULL,
    maintenance_item_id INTEGER NOT NULL,
    item_updated_at TEXT NOT NULL,
    remind_on TEXT NOT NULL,
    PRIMARY KEY (car_id, maintenance_item_id),
    FOREIGN KEY (car_id, maintenance_item_id) REFERENCES maintenance_items(car_id, id) ON DELETE CASCADE
);

-- One sender per car, even during a rolling restart. No open transaction while calling Telegram.
CREATE TABLE reminder_checks (
    car_id INTEGER PRIMARY KEY REFERENCES cars(id) ON DELETE CASCADE,
    lease TEXT,
    lease_until INTEGER NOT NULL DEFAULT 0,
    mileage_prompt_for TEXT
);

-- +goose Down
DROP TABLE reminder_checks;
DROP TABLE reminder_snoozes;
DROP TABLE scheduled_reminders;
