-- +goose Up
CREATE TABLE warranties (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    expense_id INTEGER,
    service_log_id INTEGER,
    title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
    start_date TEXT NOT NULL,
    months INTEGER NOT NULL CHECK (months BETWEEN 1 AND 120),
    start_km INTEGER CHECK (start_km BETWEEN 0 AND 9999999),
    distance_km INTEGER CHECK (distance_km BETWEEN 1 AND 1000000),
    notified_at TEXT,
    PRIMARY KEY (car_id, id),
    CHECK ((expense_id IS NULL) <> (service_log_id IS NULL)),
    CHECK ((start_km IS NULL) = (distance_km IS NULL)),
    FOREIGN KEY (car_id, expense_id) REFERENCES expenses(car_id, id) ON DELETE CASCADE,
    FOREIGN KEY (car_id, service_log_id) REFERENCES service_logs(car_id, id) ON DELETE CASCADE
);

-- +goose Down
DROP TABLE warranties;
