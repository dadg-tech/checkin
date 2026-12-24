-- +goose Up
CREATE TABLE process_health (
    role_name TEXT PRIMARY KEY,
    snapshot TEXT NOT NULL
);

-- +goose Down
DROP TABLE process_health;
