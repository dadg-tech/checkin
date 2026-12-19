-- +goose Up
ALTER TABLE product_analytics_meta ADD COLUMN retention_started_at TEXT NOT NULL DEFAULT '';
UPDATE product_analytics_meta SET retention_started_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now');

-- IDs identify product actions, never bank data, message text or Telegram accounts.
CREATE TABLE retention_events (
    event_key TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    car_id INTEGER,
    event TEXT NOT NULL,
    surface TEXT NOT NULL CHECK (surface IN ('web', 'miniapp', 'telegram', 'mcp', 'automation', 'unknown')),
    occurred_at TEXT NOT NULL,
    flow_key TEXT,
    target TEXT,
    notification_kind TEXT,
    notification_key TEXT,
    message_key TEXT
) WITHOUT ROWID;

CREATE INDEX retention_events_user_time ON retention_events(user_id, occurred_at, event);
CREATE INDEX retention_events_event_time ON retention_events(event, occurred_at);
CREATE UNIQUE INDEX retention_notification_key ON retention_events(notification_key) WHERE event = 'notification_sent';
CREATE UNIQUE INDEX retention_message_key ON retention_events(message_key) WHERE event = 'notification_sent' AND message_key IS NOT NULL;

-- +goose Down
DROP TABLE retention_events;
ALTER TABLE product_analytics_meta DROP COLUMN retention_started_at;
