-- +goose Up
CREATE TABLE IF NOT EXISTS error_issues (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    fingerprint TEXT NOT NULL UNIQUE,
    source TEXT NOT NULL,
    level TEXT NOT NULL,
    title TEXT NOT NULL,
    sample_message TEXT NOT NULL,
    sample_stack TEXT NOT NULL DEFAULT '',
    sample_route TEXT NOT NULL DEFAULT '',
    sample_meta_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'ignored')),
    occurrences INTEGER NOT NULL DEFAULT 1,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    last_alerted_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_error_issues_status_last_seen
    ON error_issues (status, last_seen_at DESC);

-- +goose Down
DROP TABLE IF EXISTS error_issues;
