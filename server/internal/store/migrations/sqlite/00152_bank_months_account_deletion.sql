-- +goose Up
-- Deleting an account clears expense authors after its cars are gone.
DROP TRIGGER bank_month_expense_update;
-- +goose StatementBegin
CREATE TRIGGER bank_month_expense_update AFTER UPDATE ON expenses
BEGIN
    INSERT INTO bank_months(car_id, month, revision)
    SELECT m.car_id, m.month, 1 FROM (
        SELECT OLD.car_id AS car_id, substr(OLD.entry_date, 1, 7) AS month
        UNION
        SELECT NEW.car_id, substr(NEW.entry_date, 1, 7)
    ) AS m
    WHERE EXISTS (SELECT 1 FROM cars WHERE id = m.car_id)
    ON CONFLICT(car_id, month) DO UPDATE SET revision = revision + 1, batch_id = NULL;
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER bank_month_expense_update;
-- +goose StatementBegin
CREATE TRIGGER bank_month_expense_update AFTER UPDATE ON expenses
BEGIN
    INSERT INTO bank_months(car_id, month, revision)
    SELECT OLD.car_id, substr(OLD.entry_date, 1, 7), 1
    UNION SELECT NEW.car_id, substr(NEW.entry_date, 1, 7), 1
    ON CONFLICT(car_id, month) DO UPDATE SET revision = revision + 1, batch_id = NULL;
END;
-- +goose StatementEnd
