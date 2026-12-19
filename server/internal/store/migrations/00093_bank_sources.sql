-- +goose Up
-- More local statement parsers now send their bank id in BankItem.Bank.
-- Rebuild only the constrained columns and preserve every existing row.
-- Pause the reconciliation triggers around the rebuild so the internal
-- UPDATE of expenses does not change bank_months.revision or clear batch_id.
DROP TRIGGER IF EXISTS bank_month_linked_expense_update;
DROP TRIGGER IF EXISTS bank_month_expense_update;

CREATE TABLE bank_operations_v93 (
    car_id INTEGER NOT NULL,
    batch_id INTEGER NOT NULL,
    expense_id INTEGER NOT NULL,
    fingerprint TEXT NOT NULL,
    bank TEXT NOT NULL CHECK (bank IN ('sber', 'tbank', 'alfa', 'notice', 'vtb', 'ozon', 'yandex_pay', 'raiffeisen')),
    operation_date TEXT NOT NULL,
    operation_time TEXT NOT NULL,
    amount_kopecks INTEGER NOT NULL CHECK (amount_kopecks > 0),
    merchant TEXT NOT NULL,
    rule_category TEXT,
    created_expense INTEGER NOT NULL CHECK (created_expense IN (0, 1)),
    PRIMARY KEY (car_id, fingerprint),
    FOREIGN KEY (car_id, batch_id) REFERENCES bank_imports(car_id, id) ON DELETE CASCADE,
    FOREIGN KEY (car_id, expense_id) REFERENCES expenses(car_id, id) ON DELETE CASCADE
);
INSERT INTO bank_operations_v93(car_id, batch_id, expense_id, fingerprint, bank, operation_date,
    operation_time, amount_kopecks, merchant, rule_category, created_expense)
SELECT car_id, batch_id, expense_id, fingerprint, bank, operation_date,
    operation_time, amount_kopecks, merchant, rule_category, created_expense
FROM bank_operations;
DROP TABLE bank_operations;
ALTER TABLE bank_operations_v93 RENAME TO bank_operations;
CREATE UNIQUE INDEX bank_operations_source_idx ON bank_operations(car_id, expense_id, (bank = 'notice'));
CREATE INDEX bank_operations_batch_idx ON bank_operations(car_id, batch_id);

DROP INDEX IF EXISTS expenses_external_idx;
DROP INDEX IF EXISTS expenses_legacy_external_idx;
ALTER TABLE expenses ADD COLUMN new_source TEXT NOT NULL DEFAULT 'manual' CHECK (new_source IN (
    'manual','qr','photo','voice','sber','tbank','alfa','notice','bank','vtb','ozon','yandex_pay','raiffeisen'
));
UPDATE expenses SET new_source = source;
ALTER TABLE expenses DROP COLUMN source;
ALTER TABLE expenses RENAME COLUMN new_source TO source;
CREATE UNIQUE INDEX expenses_external_idx ON expenses(car_id, source, external_transaction_id)
    WHERE external_transaction_id IS NOT NULL AND external_transaction_id <> '';
CREATE INDEX expenses_legacy_external_idx ON expenses(car_id, source,
    trim(external_transaction_id, char(9,10,11,12,13,32,133,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288)))
    WHERE external_transaction_id <>
    trim(external_transaction_id, char(9,10,11,12,13,32,133,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288));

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
-- Pause the reconciliation triggers before any data rewrite or table rebuild.
DROP TRIGGER IF EXISTS bank_month_linked_expense_update;
DROP TRIGGER IF EXISTS bank_month_expense_update;

-- The previous schema cannot store the new banks. Map statement links to a
-- legacy statement source (non-notice) so paired notice+statement links keep
-- unique (car_id, expense_id, bank = 'notice'), and map expenses to 'bank'.
UPDATE expenses
SET source = 'bank'
WHERE source IN ('vtb', 'ozon', 'yandex_pay', 'raiffeisen');

CREATE TABLE bank_operations_v92 (
    car_id INTEGER NOT NULL,
    batch_id INTEGER NOT NULL,
    expense_id INTEGER NOT NULL,
    fingerprint TEXT NOT NULL,
    bank TEXT NOT NULL CHECK (bank IN ('sber', 'tbank', 'alfa', 'notice')),
    operation_date TEXT NOT NULL,
    operation_time TEXT NOT NULL,
    amount_kopecks INTEGER NOT NULL CHECK (amount_kopecks > 0),
    merchant TEXT NOT NULL,
    rule_category TEXT,
    created_expense INTEGER NOT NULL CHECK (created_expense IN (0, 1)),
    PRIMARY KEY (car_id, fingerprint),
    FOREIGN KEY (car_id, batch_id) REFERENCES bank_imports(car_id, id) ON DELETE CASCADE,
    FOREIGN KEY (car_id, expense_id) REFERENCES expenses(car_id, id) ON DELETE CASCADE
);
INSERT INTO bank_operations_v92(car_id, batch_id, expense_id, fingerprint, bank, operation_date,
    operation_time, amount_kopecks, merchant, rule_category, created_expense)
SELECT car_id, batch_id, expense_id, fingerprint,
    CASE WHEN bank IN ('vtb', 'ozon', 'yandex_pay', 'raiffeisen') THEN 'tbank' ELSE bank END,
    operation_date, operation_time, amount_kopecks, merchant, rule_category, created_expense
FROM bank_operations;
DROP TABLE bank_operations;
ALTER TABLE bank_operations_v92 RENAME TO bank_operations;
CREATE UNIQUE INDEX bank_operations_source_idx ON bank_operations(car_id, expense_id, (bank = 'notice'));
CREATE INDEX bank_operations_batch_idx ON bank_operations(car_id, batch_id);

DROP INDEX IF EXISTS expenses_external_idx;
DROP INDEX IF EXISTS expenses_legacy_external_idx;
ALTER TABLE expenses ADD COLUMN new_source TEXT NOT NULL DEFAULT 'manual' CHECK (new_source IN (
    'manual','qr','photo','voice','sber','tbank','alfa','notice','bank'
));
UPDATE expenses SET new_source = source;
ALTER TABLE expenses DROP COLUMN source;
ALTER TABLE expenses RENAME COLUMN new_source TO source;
CREATE UNIQUE INDEX expenses_external_idx ON expenses(car_id, source, external_transaction_id)
    WHERE external_transaction_id IS NOT NULL AND external_transaction_id <> '';
CREATE INDEX expenses_legacy_external_idx ON expenses(car_id, source,
    trim(external_transaction_id, char(9,10,11,12,13,32,133,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288)))
    WHERE external_transaction_id <>
    trim(external_transaction_id, char(9,10,11,12,13,32,133,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288));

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
