-- +goose Up
CREATE TABLE annual_wrapped_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    year INTEGER NOT NULL CHECK (year BETWEEN 2000 AND 9999),
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json) AND json_type(payload_json) = 'object'),
    share_token_hash TEXT UNIQUE,
    include_amounts INTEGER NOT NULL DEFAULT 0 CHECK (include_amounts IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (car_id, year)
);
CREATE INDEX annual_wrapped_snapshots_user_year_idx ON annual_wrapped_snapshots(user_id, year);

-- +goose Down
DROP INDEX annual_wrapped_snapshots_user_year_idx;
DROP TABLE annual_wrapped_snapshots;
