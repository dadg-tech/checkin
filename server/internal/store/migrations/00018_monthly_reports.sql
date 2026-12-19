-- +goose Up
ALTER TABLE users ADD COLUMN notify_monthly_report INTEGER NOT NULL DEFAULT 1 CHECK (notify_monthly_report IN (0, 1));
UPDATE users SET notify_monthly_report = 0 WHERE notify_due_soon = 0 AND notify_overdue = 0;

CREATE TABLE monthly_report_deliveries (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    report_month TEXT NOT NULL,
    claimed_at INTEGER NOT NULL,
    telegram_message_id INTEGER,
    PRIMARY KEY (car_id, report_month)
);

-- +goose Down
DROP TABLE monthly_report_deliveries;
ALTER TABLE users DROP COLUMN notify_monthly_report;
