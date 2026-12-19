-- +goose Up
-- Wake the reminder worker when a policy is added, renewed or removed.
-- next_run_at = 0 means due on the next tick. Already-due cars stay at 0.
-- +goose StatementBegin
CREATE TRIGGER schedule_insurance_policies_insert AFTER INSERT ON insurance_policies
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_insurance_policies_update AFTER UPDATE OF end_date, kind ON insurance_policies
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_insurance_policies_delete AFTER DELETE ON insurance_policies
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = OLD.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
WHERE next_run_at IS NOT 0
  AND car_id IN (
    SELECT p.car_id FROM insurance_policies p
    JOIN cars c ON c.id = p.car_id
    WHERE c.archived_at IS NULL AND p.end_date >= date('now')
  );

-- +goose Down
DROP TRIGGER schedule_insurance_policies_delete;
DROP TRIGGER schedule_insurance_policies_update;
DROP TRIGGER schedule_insurance_policies_insert;
