-- +goose Up
CREATE TABLE parking_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    spot_note TEXT NOT NULL DEFAULT '',
    zone_code TEXT NOT NULL DEFAULT '',
    city_code TEXT NOT NULL DEFAULT '',
    latitude REAL,
    longitude REAL,
    photo_path TEXT NOT NULL DEFAULT '',
    photo_mime TEXT NOT NULL DEFAULT '',
    photo_size INTEGER NOT NULL DEFAULT 0,
    started_at TEXT NOT NULL,
    expires_at TEXT,
    warn_minutes INTEGER NOT NULL DEFAULT 10,
    warn_sent_at TEXT,
    warn_claim_token TEXT,
    warn_claimed_at TEXT,
    hourly_rate_kopecks INTEGER,
    expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    ended_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_parking_sessions_active_car ON parking_sessions(car_id) WHERE ended_at IS NULL;
CREATE INDEX idx_parking_sessions_due_warn ON parking_sessions(expires_at) WHERE ended_at IS NULL AND expires_at IS NOT NULL AND warn_sent_at IS NULL;

-- +goose Down
DROP TABLE parking_sessions;
