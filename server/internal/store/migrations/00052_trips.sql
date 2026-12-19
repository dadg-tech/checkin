-- +goose Up
CREATE TABLE trips (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
    budget_kopecks INTEGER CHECK (budget_kopecks BETWEEN 1 AND 10000000000),
    started_at TEXT NOT NULL,
    finished_at TEXT,
    start_odometer_km INTEGER NOT NULL CHECK (start_odometer_km BETWEEN 1 AND 9999999),
    end_odometer_km INTEGER CHECK (end_odometer_km BETWEEN start_odometer_km AND 9999999),
    start_expense_seq INTEGER NOT NULL,
    end_expense_seq INTEGER CHECK (end_expense_seq >= start_expense_seq),
    created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    request_key TEXT NOT NULL,
    UNIQUE (car_id, request_key),
    CHECK ((finished_at IS NULL) = (end_odometer_km IS NULL)),
    CHECK ((finished_at IS NULL) = (end_expense_seq IS NULL))
);
CREATE UNIQUE INDEX trips_active_idx ON trips(car_id) WHERE finished_at IS NULL;
CREATE INDEX trips_history_idx ON trips(car_id, id DESC);

-- +goose Down
DROP TABLE trips;
