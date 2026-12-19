-- +goose Up
CREATE TABLE agreed_estimates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 20000),
    maintenance_item_id INTEGER REFERENCES maintenance_items(id) ON DELETE SET NULL,
    issue_id INTEGER REFERENCES car_issues(id) ON DELETE SET NULL,
    created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    request_key TEXT NOT NULL,
    request_hash BLOB NOT NULL,
    CHECK (maintenance_item_id IS NULL OR issue_id IS NULL),
    UNIQUE (car_id, id),
    UNIQUE (car_id, request_key),
    FOREIGN KEY (car_id, maintenance_item_id) REFERENCES maintenance_items(car_id, id),
    FOREIGN KEY (car_id, issue_id) REFERENCES car_issues(car_id, id)
);

-- +goose Down
DROP TABLE agreed_estimates;
