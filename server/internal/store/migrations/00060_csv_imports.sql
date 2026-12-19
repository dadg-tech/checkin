-- +goose Up
-- Keep only the receipt needed to answer a retry after a lost response.
CREATE TABLE csv_imports (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    preview_token TEXT NOT NULL,
    request_digest BLOB NOT NULL,
    imported INTEGER NOT NULL,
    skipped INTEGER NOT NULL,
    invalid INTEGER NOT NULL,
    total_kopecks INTEGER NOT NULL,
    last_month TEXT NOT NULL,
    PRIMARY KEY (car_id, preview_token)
);

-- +goose Down
DROP TABLE csv_imports;
