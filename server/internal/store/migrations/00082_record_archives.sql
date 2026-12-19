-- +goose Up
CREATE TABLE record_archives (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    record_type TEXT NOT NULL CHECK (record_type IN ('expense', 'service_log', 'odometer_reading')),
    record_id INTEGER NOT NULL,
    author_user_id INTEGER,
    payload TEXT NOT NULL CHECK (json_type(payload) = 'object'),
    archived_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    archived_at TEXT NOT NULL,
    restored_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    restored_at TEXT,
    PRIMARY KEY (car_id, record_type, record_id)
) WITHOUT ROWID;

CREATE TABLE record_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    record_type TEXT NOT NULL CHECK (record_type IN ('expense', 'service_log', 'odometer_reading')),
    record_id INTEGER NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('update', 'delete', 'restore')),
    actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    actor_display_name TEXT NOT NULL DEFAULT '',
    changes TEXT NOT NULL DEFAULT '[]' CHECK (json_type(changes) = 'array'),
    created_at TEXT NOT NULL
);
CREATE INDEX record_audit_record ON record_audit(car_id, record_type, record_id, id);

-- +goose Down
DROP INDEX record_audit_record;
DROP TABLE record_audit;
DROP TABLE record_archives;
