-- +goose Up
CREATE TABLE bank_imports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    request_key TEXT NOT NULL,
    request_digest BLOB NOT NULL,
    created_at TEXT NOT NULL,
    imported INTEGER NOT NULL DEFAULT 0,
    linked INTEGER NOT NULL DEFAULT 0,
    skipped INTEGER NOT NULL DEFAULT 0,
    undone INTEGER NOT NULL DEFAULT 0 CHECK (undone IN (0, 1)),
    UNIQUE (car_id, id),
    UNIQUE (car_id, request_key)
);

CREATE TABLE bank_operations (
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
-- One purchase can be confirmed by a notification and by its statement row.
CREATE UNIQUE INDEX bank_operations_source_idx ON bank_operations(car_id, expense_id, (bank = 'notice'));
CREATE INDEX bank_operations_batch_idx ON bank_operations(car_id, batch_id);

-- +goose Down
DROP TABLE bank_operations;
DROP TABLE bank_imports;
