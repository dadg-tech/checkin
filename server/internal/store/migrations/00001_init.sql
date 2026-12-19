-- +goose Up
CREATE TABLE sessions (
    token TEXT PRIMARY KEY,
    data BLOB NOT NULL,
    expiry REAL NOT NULL
);
CREATE INDEX sessions_expiry_idx ON sessions(expiry);

CREATE TABLE cars (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    name TEXT NOT NULL,
    spec TEXT NOT NULL DEFAULT '',
    plate TEXT NOT NULL DEFAULT '',
    odometer_km INTEGER NOT NULL DEFAULT 0,
    odometer_updated_at TEXT,
    photo_path TEXT,
    photo_content_type TEXT,
    photo_updated_at TEXT,
    photo_focal_y INTEGER NOT NULL DEFAULT 50 CHECK (photo_focal_y BETWEEN 0 AND 100),
    photo_style TEXT NOT NULL DEFAULT 'cover' CHECK (photo_style IN ('cover', 'studio')),
    updated_at TEXT NOT NULL
);

CREATE TABLE expenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entry_date TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('fuel', 'service', 'wash', 'parking', 'insurance', 'other')),
    amount_kopecks INTEGER NOT NULL CHECK (amount_kopecks > 0),
    liters_ml INTEGER CHECK (liters_ml > 0),
    odometer_km INTEGER CHECK (odometer_km > 0),
    comment TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'qr', 'photo', 'voice')),
    idempotency_key TEXT UNIQUE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX expenses_date_idx ON expenses(entry_date DESC, id DESC);

CREATE TABLE odometer_readings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    odometer_km INTEGER NOT NULL CHECK (odometer_km > 0),
    recorded_date TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('manual', 'expense')),
    expense_id INTEGER UNIQUE REFERENCES expenses(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL
);
CREATE INDEX odometer_readings_latest_idx ON odometer_readings(recorded_date DESC, odometer_km DESC, id DESC);

-- +goose Down
DROP TABLE odometer_readings;
DROP TABLE expenses;
DROP TABLE cars;
DROP TABLE sessions;
