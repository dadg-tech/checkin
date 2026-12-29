-- +goose Up
ALTER TABLE users ADD COLUMN notify_recommendations INTEGER NOT NULL DEFAULT 0 CHECK (notify_recommendations IN (0, 1));
ALTER TABLE users ADD COLUMN notify_monthly_report_explicit INTEGER NOT NULL DEFAULT 0 CHECK (notify_monthly_report_explicit IN (0, 1));

-- The legacy monthly report default was enabled. Only an explicit post-migration
-- opt-in (notify_monthly_report_explicit = 1) may enable the expanded Telegram report.
UPDATE users SET notify_monthly_report = 0 WHERE notify_monthly_report_explicit = 0;

CREATE TABLE car_recommendation_states (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    recommendation_key TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'snoozed', 'dismissed')),
    snoozed_until INTEGER NOT NULL DEFAULT 0,
    notified_at INTEGER NOT NULL DEFAULT 0,
    acted_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    acted_at TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (car_id, recommendation_key)
);

CREATE INDEX car_recommendation_states_notified_idx ON car_recommendation_states(car_id, notified_at);

-- +goose StatementBegin
CREATE TRIGGER enforce_monthly_report_opt_in_after_insert
AFTER INSERT ON users
WHEN NEW.notify_monthly_report <> 0 AND NEW.notify_monthly_report_explicit = 0
BEGIN
    UPDATE users SET notify_monthly_report = 0 WHERE id = NEW.id;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER enforce_monthly_report_opt_in_after_update
AFTER UPDATE OF notify_monthly_report ON users
WHEN NEW.notify_monthly_report <> 0 AND NEW.notify_monthly_report_explicit = 0
BEGIN
    UPDATE users SET notify_monthly_report = 0 WHERE id = NEW.id;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_recommendations_preference_change
AFTER UPDATE OF notify_recommendations ON users
WHEN OLD.notify_recommendations <> NEW.notify_recommendations
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id IN (SELECT id FROM cars WHERE user_id = NEW.id AND archived_at IS NULL);
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER schedule_recommendations_preference_change;
DROP TRIGGER enforce_monthly_report_opt_in_after_update;
DROP TRIGGER enforce_monthly_report_opt_in_after_insert;
DROP INDEX car_recommendation_states_notified_idx;
DROP TABLE car_recommendation_states;
ALTER TABLE users DROP COLUMN notify_monthly_report_explicit;
ALTER TABLE users DROP COLUMN notify_recommendations;
