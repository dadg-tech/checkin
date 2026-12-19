-- +goose Up
CREATE TABLE automation_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    car_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    scope TEXT NOT NULL CHECK (scope IN ('fuel', 'odometer')),
    digest BLOB NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    FOREIGN KEY (user_id, car_id) REFERENCES cars(user_id, id) ON DELETE CASCADE
);
CREATE INDEX automation_tokens_car_idx ON automation_tokens(user_id, car_id, id DESC);

-- +goose Down
DROP INDEX automation_tokens_car_idx;
DROP TABLE automation_tokens;
