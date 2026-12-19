-- +goose Up
-- An old bot button cannot undo a reviewed visit or restore a stale schedule,
-- even after the user subsequently deletes its payment.
ALTER TABLE telegram_intake_batches ADD COLUMN confirmed_visit INTEGER NOT NULL DEFAULT 0 CHECK (confirmed_visit IN (0, 1));

-- Legacy service_logs.expense_id is unique for payments created with a log.
-- A payment recorded separately can cover multiple rows of the same order.
CREATE TABLE service_log_payments (
    car_id INTEGER NOT NULL,
    service_log_id INTEGER NOT NULL,
    expense_id INTEGER NOT NULL,
    PRIMARY KEY (car_id, service_log_id),
    FOREIGN KEY (car_id, service_log_id) REFERENCES service_logs(car_id, id) ON DELETE CASCADE,
    FOREIGN KEY (car_id, expense_id) REFERENCES expenses(car_id, id) ON DELETE CASCADE
);
CREATE INDEX service_log_payments_expense_idx ON service_log_payments(car_id, expense_id);

CREATE TABLE work_orders (
    car_id INTEGER NOT NULL,
    expense_id INTEGER NOT NULL,
    estimate_id INTEGER REFERENCES agreed_estimates(id) ON DELETE SET NULL,
    text TEXT NOT NULL CHECK (length(text) <= 20000),
    created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    request_key TEXT NOT NULL,
    request_hash BLOB NOT NULL,
    log_ids TEXT NOT NULL CHECK (json_type(log_ids) = 'array'),
    PRIMARY KEY (car_id, expense_id),
    UNIQUE (car_id, estimate_id),
    UNIQUE (car_id, request_key),
    FOREIGN KEY (car_id, expense_id) REFERENCES expenses(car_id, id) ON DELETE CASCADE,
    FOREIGN KEY (car_id, estimate_id) REFERENCES agreed_estimates(car_id, id)
);

-- +goose Down
DROP TABLE work_orders;
DROP TABLE service_log_payments;
ALTER TABLE telegram_intake_batches DROP COLUMN confirmed_visit;
