-- +goose Up
-- Zero means due on the next tick. NULL parks cars without time-based work.
CREATE TABLE reminder_schedule (
    car_id INTEGER PRIMARY KEY REFERENCES cars(id) ON DELETE CASCADE,
    next_run_at INTEGER,
    revision INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX reminder_schedule_due ON reminder_schedule(next_run_at)
    WHERE next_run_at IS NOT NULL;

INSERT INTO reminder_schedule(car_id, next_run_at)
SELECT id, CASE WHEN archived_at IS NULL AND (
    EXISTS (SELECT 1 FROM maintenance_items WHERE car_id = cars.id)
    OR EXISTS (SELECT 1 FROM scheduled_reminders WHERE car_id = cars.id AND sent_at IS NULL)
    OR EXISTS (SELECT 1 FROM expenses WHERE car_id = cars.id)
    OR EXISTS (SELECT 1 FROM odometer_readings WHERE car_id = cars.id)
    OR EXISTS (SELECT 1 FROM warranties WHERE car_id = cars.id AND notified_at IS NULL)
) THEN 0 END FROM cars;

-- +goose StatementBegin
CREATE TRIGGER schedule_new_car AFTER INSERT ON cars
BEGIN
    INSERT INTO reminder_schedule(car_id) VALUES (NEW.id);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_car_change AFTER UPDATE OF archived_at, user_id, odometer_km, odometer_updated_at ON cars
BEGIN
    UPDATE reminder_schedule SET next_run_at = CASE WHEN NEW.archived_at IS NULL THEN 0 END,
        revision = revision + 1 WHERE car_id = NEW.id;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_owner_change AFTER UPDATE OF telegram_id, notify_due_soon, notify_overdue,
    notify_monthly_report, notify_missed_fuel, whitelisted, channel_member ON users
WHEN OLD.telegram_id IS NOT NEW.telegram_id OR OLD.notify_due_soon <> NEW.notify_due_soon
    OR OLD.notify_overdue <> NEW.notify_overdue OR OLD.notify_monthly_report <> NEW.notify_monthly_report
    OR OLD.notify_missed_fuel <> NEW.notify_missed_fuel OR OLD.whitelisted <> NEW.whitelisted
    OR OLD.channel_member <> NEW.channel_member
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id IN (SELECT id FROM cars WHERE user_id = NEW.id AND archived_at IS NULL);
END;
-- +goose StatementEnd

-- Changes that can advance delivery invalidate the plan in the same transaction.
-- Only the first write in a batch needs to wake the car.
-- Delivery acknowledgments themselves must not invalidate it.
-- +goose StatementBegin
CREATE TRIGGER schedule_maintenance_items_insert AFTER INSERT ON maintenance_items
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_maintenance_items_update AFTER UPDATE ON maintenance_items
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_maintenance_items_delete AFTER DELETE ON maintenance_items
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = OLD.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_scheduled_reminders_insert AFTER INSERT ON scheduled_reminders
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_scheduled_reminders_update AFTER UPDATE OF remind_on ON scheduled_reminders
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_reminder_snoozes_insert AFTER INSERT ON reminder_snoozes
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_reminder_snoozes_update AFTER UPDATE ON reminder_snoozes
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_reminder_snoozes_delete AFTER DELETE ON reminder_snoozes
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = OLD.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_warranties_insert AFTER INSERT ON warranties
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_warranties_update AFTER UPDATE OF start_date, months, start_km, distance_km ON warranties
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_expenses_insert AFTER INSERT ON expenses
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_expenses_update AFTER UPDATE ON expenses
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_expenses_delete AFTER DELETE ON expenses
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = OLD.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_odometer_readings_insert AFTER INSERT ON odometer_readings
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_odometer_readings_update AFTER UPDATE ON odometer_readings
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_odometer_readings_delete AFTER DELETE ON odometer_readings
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = OLD.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER schedule_odometer_readings_delete;
DROP TRIGGER schedule_odometer_readings_update;
DROP TRIGGER schedule_odometer_readings_insert;
DROP TRIGGER schedule_expenses_delete;
DROP TRIGGER schedule_expenses_update;
DROP TRIGGER schedule_expenses_insert;
DROP TRIGGER schedule_warranties_update;
DROP TRIGGER schedule_warranties_insert;
DROP TRIGGER schedule_reminder_snoozes_delete;
DROP TRIGGER schedule_reminder_snoozes_update;
DROP TRIGGER schedule_reminder_snoozes_insert;
DROP TRIGGER schedule_scheduled_reminders_update;
DROP TRIGGER schedule_scheduled_reminders_insert;
DROP TRIGGER schedule_maintenance_items_delete;
DROP TRIGGER schedule_maintenance_items_update;
DROP TRIGGER schedule_maintenance_items_insert;
DROP TRIGGER schedule_owner_change;
DROP TRIGGER schedule_car_change;
DROP TRIGGER schedule_new_car;
DROP TABLE reminder_schedule;
