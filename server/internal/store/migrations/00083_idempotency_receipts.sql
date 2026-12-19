-- +goose Up
CREATE TABLE idempotency_receipts (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    operation TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    request_hash BLOB NOT NULL CHECK (length(request_hash) = 32),
    record_id INTEGER NOT NULL,
    created INTEGER NOT NULL CHECK (created IN (0, 1)),
    created_at TEXT NOT NULL,
    PRIMARY KEY (car_id, operation, idempotency_key)
);

ALTER TABLE odometer_readings ADD COLUMN idempotency_key TEXT;
CREATE UNIQUE INDEX odometer_readings_idempotency_key
    ON odometer_readings(car_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

-- +goose Down
DROP INDEX odometer_readings_idempotency_key;
ALTER TABLE odometer_readings DROP COLUMN idempotency_key;
DROP TABLE idempotency_receipts;
