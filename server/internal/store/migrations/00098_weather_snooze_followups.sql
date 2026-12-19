-- +goose Up
ALTER TABLE scheduled_reminders ADD COLUMN weather_follow_up INTEGER NOT NULL DEFAULT 0 CHECK (weather_follow_up IN (0, 1));

UPDATE scheduled_reminders AS r SET weather_follow_up=1
WHERE r.sent_at IS NULL AND EXISTS (
    SELECT 1 FROM weather_trigger_deliveries w
    WHERE w.car_id=r.car_id AND w.snoozed_on=r.remind_on
    AND r.title=CASE w.trigger_kind
        WHEN 'cold_tires_5c' THEN 'Пора поставить зимние шины и проверить омывайку'
        WHEN 'frost_battery_15c' THEN 'Проверьте АКБ и запас незамерзайки'
    END
);

-- +goose StatementBegin
CREATE TRIGGER schedule_weather_preference_change AFTER UPDATE OF notify_weather ON users
WHEN OLD.notify_weather <> NEW.notify_weather
BEGIN
    UPDATE reminder_schedule SET next_run_at=0, revision=revision+1
    WHERE car_id IN (SELECT id FROM cars WHERE user_id=NEW.id AND archived_at IS NULL);
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER schedule_weather_preference_change;
ALTER TABLE scheduled_reminders DROP COLUMN weather_follow_up;
