-- +goose Up
ALTER TABLE expense_templates ADD COLUMN created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE expense_templates ADD COLUMN recurrence_kind TEXT NOT NULL DEFAULT '' CHECK (recurrence_kind IN ('', 'monthly', 'quarterly', 'yearly'));
ALTER TABLE expense_templates ADD COLUMN recurrence_day INTEGER CHECK (recurrence_day BETWEEN 1 AND 31);
ALTER TABLE expense_templates ADD COLUMN recurrence_month INTEGER CHECK (recurrence_month BETWEEN 1 AND 12);
ALTER TABLE expense_templates ADD COLUMN next_due_date TEXT;
ALTER TABLE expense_templates ADD COLUMN last_confirmed_date TEXT;
ALTER TABLE expense_templates ADD COLUMN last_processed_due_date TEXT;
ALTER TABLE expense_templates ADD COLUMN last_reminded_date TEXT;

CREATE TABLE recurring_template_confirmations (
    template_id INTEGER NOT NULL REFERENCES expense_templates(id) ON DELETE CASCADE,
    request_key TEXT NOT NULL,
    due_date TEXT NOT NULL,
    expense_id INTEGER NOT NULL,
    PRIMARY KEY (template_id, request_key)
) WITHOUT ROWID;

CREATE INDEX recurring_templates_due ON expense_templates(car_id, next_due_date)
    WHERE recurrence_kind <> '' AND last_reminded_date IS NOT next_due_date;

-- +goose StatementBegin
CREATE TRIGGER schedule_recurring_template_insert AFTER INSERT ON expense_templates
WHEN NEW.next_due_date IS NOT NULL
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_recurring_template_update AFTER UPDATE OF next_due_date ON expense_templates
WHEN NEW.next_due_date IS NOT OLD.next_due_date
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER schedule_recurring_template_update;
DROP TRIGGER schedule_recurring_template_insert;
DROP INDEX recurring_templates_due;
DROP TABLE recurring_template_confirmations;
ALTER TABLE expense_templates DROP COLUMN last_reminded_date;
ALTER TABLE expense_templates DROP COLUMN last_processed_due_date;
ALTER TABLE expense_templates DROP COLUMN last_confirmed_date;
ALTER TABLE expense_templates DROP COLUMN next_due_date;
ALTER TABLE expense_templates DROP COLUMN recurrence_month;
ALTER TABLE expense_templates DROP COLUMN recurrence_day;
ALTER TABLE expense_templates DROP COLUMN recurrence_kind;
ALTER TABLE expense_templates DROP COLUMN created_by_user_id;
