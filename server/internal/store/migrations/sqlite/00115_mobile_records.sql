-- +goose Up
CREATE TABLE car_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    kind TEXT NOT NULL CHECK (kind IN ('note', 'issue')),
    body TEXT NOT NULL CHECK (length(body) <= 2000),
    created_at TEXT NOT NULL,
    file_path TEXT UNIQUE,
    file_name TEXT NOT NULL DEFAULT '',
    mime_type TEXT NOT NULL DEFAULT '',
    CHECK (body <> '' OR file_path IS NOT NULL),
    CHECK ((file_path IS NULL AND file_name = '' AND mime_type = '') OR
           (file_path IS NOT NULL AND file_name <> '' AND mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')))
);
CREATE INDEX car_notes_car_idx ON car_notes(car_id, id DESC);
CREATE INDEX car_notes_author_idx ON car_notes(created_by_user_id);

CREATE TABLE driver_license_expiries (
    user_id INTEGER NOT NULL PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    expiry TEXT NOT NULL CHECK (length(expiry) = 10)
);

CREATE TABLE car_osago_expiries (
    car_id INTEGER NOT NULL PRIMARY KEY REFERENCES cars(id) ON DELETE CASCADE,
    expiry TEXT NOT NULL CHECK (length(expiry) = 10)
);

CREATE TABLE car_event_reads (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    event_key TEXT NOT NULL CHECK (length(event_key) BETWEEN 1 AND 160),
    PRIMARY KEY (car_id, user_id, event_key)
);
CREATE INDEX car_event_reads_user_idx ON car_event_reads(user_id);

-- +goose Down
DELETE FROM mcp_action_receipts WHERE request_key LIKE 'http:car-note:%';
DROP TABLE car_event_reads;
DROP TABLE car_osago_expiries;
DROP TABLE driver_license_expiries;
DROP TABLE car_notes;
