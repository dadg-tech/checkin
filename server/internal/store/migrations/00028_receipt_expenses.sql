-- +goose Up
CREATE TABLE receipt_expense_batches (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    request_key TEXT NOT NULL,
    request_digest BLOB NOT NULL,
    expense_ids TEXT NOT NULL,
    PRIMARY KEY (car_id, request_key)
) WITHOUT ROWID;

-- +goose Down
DROP TABLE receipt_expense_batches;
