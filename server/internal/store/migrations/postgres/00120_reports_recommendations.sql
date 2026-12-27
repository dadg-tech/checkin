-- +goose Up
ALTER TABLE users ADD COLUMN notify_recommendations BIGINT NOT NULL DEFAULT 0 CHECK (notify_recommendations IN (0, 1));
ALTER TABLE users ADD COLUMN notify_monthly_report_explicit BIGINT NOT NULL DEFAULT 0 CHECK (notify_monthly_report_explicit IN (0, 1));

-- The legacy monthly report default was enabled. Only an explicit post-migration
-- opt-in (notify_monthly_report_explicit = 1) may enable the expanded Telegram report.
ALTER TABLE users ALTER COLUMN notify_monthly_report SET DEFAULT 0;
UPDATE users SET notify_monthly_report = 0 WHERE notify_monthly_report_explicit = 0;
ALTER TABLE users ADD CONSTRAINT users_monthly_report_explicit_check
    CHECK (notify_monthly_report = 0 OR notify_monthly_report_explicit = 1);

CREATE TABLE car_recommendation_states (
    car_id BIGINT NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    recommendation_key TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'snoozed', 'dismissed')),
    snoozed_until BIGINT NOT NULL DEFAULT 0,
    notified_at BIGINT NOT NULL DEFAULT 0,
    acted_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
    acted_at TEXT,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    PRIMARY KEY (car_id, recommendation_key)
);

CREATE INDEX car_recommendation_states_notified_idx ON car_recommendation_states(car_id, notified_at);

CREATE TRIGGER schedule_recommendations_preference_change
AFTER UPDATE OF notify_recommendations ON users FOR EACH ROW
WHEN (OLD.notify_recommendations <> NEW.notify_recommendations)
EXECUTE FUNCTION trg_schedule_user_cars();

-- +goose Down
DROP TRIGGER schedule_recommendations_preference_change ON users;
ALTER TABLE users DROP CONSTRAINT users_monthly_report_explicit_check;
DROP INDEX car_recommendation_states_notified_idx;
DROP TABLE car_recommendation_states;
ALTER TABLE users DROP COLUMN notify_monthly_report_explicit;
ALTER TABLE users DROP COLUMN notify_recommendations;
