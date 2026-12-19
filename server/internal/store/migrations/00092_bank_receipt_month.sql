-- +goose Up
-- An expense can now belong to a different month from its statement operation.
-- +goose StatementBegin
CREATE TRIGGER bank_month_linked_expense_update AFTER UPDATE ON expenses
BEGIN
    UPDATE bank_months
    SET revision = revision + 1, batch_id = NULL
    WHERE car_id = NEW.car_id
      AND month NOT IN (substr(OLD.entry_date, 1, 7), substr(NEW.entry_date, 1, 7))
      AND month IN (
        SELECT substr(operation_date, 1, 7)
        FROM bank_operations
        WHERE car_id = NEW.car_id AND expense_id = NEW.id AND bank <> 'notice'
      );
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER bank_month_linked_expense_update;
