-- +goose Up
-- Deleting an account clears expense authors after its cars are gone.
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION trg_bank_month_expense_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO bank_months(car_id, month, revision)
    SELECT m.car_id, m.month, 1 FROM (
        SELECT OLD.car_id AS car_id, substr(OLD.entry_date, 1, 7) AS month
        UNION
        SELECT NEW.car_id, substr(NEW.entry_date, 1, 7)
    ) AS m
    WHERE EXISTS (SELECT 1 FROM cars WHERE id = m.car_id)
    ON CONFLICT(car_id, month) DO UPDATE SET revision = bank_months.revision + 1, batch_id = NULL;
    RETURN NEW;
END;
$$;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION trg_bank_month_expense_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO bank_months(car_id, month, revision)
    SELECT OLD.car_id, substr(OLD.entry_date, 1, 7), 1
    UNION
    SELECT NEW.car_id, substr(NEW.entry_date, 1, 7), 1
    ON CONFLICT(car_id, month) DO UPDATE SET revision = bank_months.revision + 1, batch_id = NULL;
    RETURN NEW;
END;
$$;
-- +goose StatementEnd
