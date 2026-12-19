-- +goose Up
CREATE TABLE product_analytics_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    started_at TEXT NOT NULL
);
INSERT INTO product_analytics_meta VALUES (1, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));

-- No garage contents, amounts, names or Telegram identifiers are collected.
-- Entries survive record deletion, but are removed with the account.
CREATE TABLE product_analytics_events (
    event_key TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('activity', 'useful')),
    source TEXT NOT NULL CHECK (source IN ('web', 'telegram', 'mcp', 'automation', 'unknown')),
    occurred_at TEXT NOT NULL
) WITHOUT ROWID;
CREATE INDEX product_analytics_time_idx ON product_analytics_events(occurred_at, user_id, source, kind);
CREATE INDEX product_analytics_user_idx ON product_analytics_events(user_id, source, occurred_at, kind);

-- +goose Down
DROP TABLE product_analytics_events;
DROP TABLE product_analytics_meta;
