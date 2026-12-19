-- +goose Up
CREATE TABLE car_inbound_emails (
    car_id INTEGER PRIMARY KEY REFERENCES cars(id) ON DELETE CASCADE,
    local_part TEXT NOT NULL UNIQUE CHECK (length(local_part) BETWEEN 3 AND 80),
    created_at INTEGER NOT NULL,
    last_received_at INTEGER
);

CREATE TABLE inbound_email_drafts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    callback_token TEXT NOT NULL UNIQUE,
    fingerprint TEXT NOT NULL,
    date TEXT NOT NULL,
    amount_kopecks INTEGER NOT NULL CHECK (amount_kopecks > 0),
    category TEXT NOT NULL CHECK (category IN ('fuel', 'service', 'wash', 'parking', 'insurance', 'tires', 'other')),
    merchant TEXT NOT NULL DEFAULT '',
    liters_milli INTEGER CHECK (liters_milli IS NULL OR liters_milli > 0),
    comment TEXT NOT NULL DEFAULT '',
    source_label TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'saved', 'dismissed')),
    expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    UNIQUE (car_id, fingerprint)
);

CREATE INDEX inbound_email_drafts_car_status_idx ON inbound_email_drafts(car_id, status, id DESC);

-- +goose Down
DROP INDEX inbound_email_drafts_car_status_idx;
DROP TABLE inbound_email_drafts;
DROP TABLE car_inbound_emails;
