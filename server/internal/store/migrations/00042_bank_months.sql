-- +goose Up
-- Revision zero represents the journal at migration time. A mark points to
-- the exact import that established it. Clearing it never revives an older mark.
CREATE TABLE bank_months (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    month TEXT NOT NULL,
    revision INTEGER NOT NULL,
    batch_id INTEGER UNIQUE,
    PRIMARY KEY (car_id, month),
    FOREIGN KEY (car_id, batch_id) REFERENCES bank_imports(car_id, id) ON DELETE CASCADE
);

-- Cover every writer, including Telegram, family members, CSV and undo.
-- +goose StatementBegin
CREATE TRIGGER bank_month_expense_insert AFTER INSERT ON expenses
BEGIN
    INSERT INTO bank_months(car_id, month, revision)
    VALUES (NEW.car_id, substr(NEW.entry_date, 1, 7), 1)
    ON CONFLICT(car_id, month) DO UPDATE SET revision = revision + 1, batch_id = NULL;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER bank_month_expense_update AFTER UPDATE ON expenses
BEGIN
    INSERT INTO bank_months(car_id, month, revision)
    SELECT OLD.car_id, substr(OLD.entry_date, 1, 7), 1
    UNION SELECT NEW.car_id, substr(NEW.entry_date, 1, 7), 1
    ON CONFLICT(car_id, month) DO UPDATE SET revision = revision + 1, batch_id = NULL;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER bank_month_expense_delete AFTER DELETE ON expenses
WHEN EXISTS (SELECT 1 FROM cars WHERE id = OLD.car_id)
BEGIN
    INSERT INTO bank_months(car_id, month, revision)
    VALUES (OLD.car_id, substr(OLD.entry_date, 1, 7), 1)
    ON CONFLICT(car_id, month) DO UPDATE SET revision = revision + 1, batch_id = NULL;
END;
-- +goose StatementEnd

-- Linking and unlinking a payment also changes the data in the local preview.
-- +goose StatementBegin
CREATE TRIGGER bank_month_link AFTER INSERT ON bank_operations
BEGIN
    INSERT INTO bank_months(car_id, month, revision)
    VALUES (NEW.car_id, substr(NEW.operation_date, 1, 7), 1)
    ON CONFLICT(car_id, month) DO UPDATE SET revision = revision + 1, batch_id = NULL;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER bank_month_unlink AFTER DELETE ON bank_operations
WHEN EXISTS (SELECT 1 FROM cars WHERE id = OLD.car_id)
BEGIN
    INSERT INTO bank_months(car_id, month, revision)
    VALUES (OLD.car_id, substr(OLD.operation_date, 1, 7), 1)
    ON CONFLICT(car_id, month) DO UPDATE SET revision = revision + 1, batch_id = NULL;
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER bank_month_unlink;
DROP TRIGGER bank_month_link;
DROP TRIGGER bank_month_expense_delete;
DROP TRIGGER bank_month_expense_update;
DROP TRIGGER bank_month_expense_insert;
DROP TABLE bank_months;
