-- +goose Up
ALTER TABLE users ADD COLUMN notify_channel_telegram INTEGER NOT NULL DEFAULT 1 CHECK (notify_channel_telegram IN (0, 1));
ALTER TABLE users ADD COLUMN notify_channel_web_push INTEGER NOT NULL DEFAULT 0 CHECK (notify_channel_web_push IN (0, 1));
ALTER TABLE users ADD COLUMN notify_channel_ntfy INTEGER NOT NULL DEFAULT 0 CHECK (notify_channel_ntfy IN (0, 1));
ALTER TABLE users ADD COLUMN notify_channel_email INTEGER NOT NULL DEFAULT 0 CHECK (notify_channel_email IN (0, 1));
ALTER TABLE users ADD COLUMN ntfy_server_url TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN ntfy_topic TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN ntfy_token_enc TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN notify_email TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN notify_email_verified_at TEXT;
ALTER TABLE users ADD COLUMN notify_email_verify_token_hash TEXT;
ALTER TABLE users ADD COLUMN notify_email_verify_expires_at INTEGER;
ALTER TABLE users ADD COLUMN notify_email_verify_attempts INTEGER NOT NULL DEFAULT 0;

CREATE TABLE web_push_subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    device_label TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    last_success_at TEXT,
    last_error_at TEXT,
    failure_count INTEGER NOT NULL DEFAULT 0,
    UNIQUE (endpoint)
);

CREATE INDEX web_push_subscriptions_user_id_idx ON web_push_subscriptions(user_id);

CREATE TABLE push_vapid_keys (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    public_key TEXT NOT NULL,
    private_key TEXT NOT NULL,
    subject TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE notification_channel_outbox (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    dedup_key TEXT NOT NULL,
    channel TEXT NOT NULL CHECK (channel IN ('web_push', 'ntfy', 'email')),
    state TEXT NOT NULL CHECK (state IN ('pending', 'sending', 'uncertain', 'sent')),
    attempt TEXT NOT NULL,
    mileage_for TEXT,
    updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (car_id, dedup_key, channel)
);

-- +goose Down
DROP TABLE notification_channel_outbox;
DROP TABLE web_push_subscriptions;
DROP TABLE push_vapid_keys;
ALTER TABLE users DROP COLUMN notify_channel_telegram;
ALTER TABLE users DROP COLUMN notify_channel_web_push;
ALTER TABLE users DROP COLUMN notify_channel_ntfy;
ALTER TABLE users DROP COLUMN notify_channel_email;
ALTER TABLE users DROP COLUMN ntfy_server_url;
ALTER TABLE users DROP COLUMN ntfy_topic;
ALTER TABLE users DROP COLUMN ntfy_token_enc;
ALTER TABLE users DROP COLUMN notify_email;
ALTER TABLE users DROP COLUMN notify_email_verified_at;
ALTER TABLE users DROP COLUMN notify_email_verify_token_hash;
ALTER TABLE users DROP COLUMN notify_email_verify_expires_at;
ALTER TABLE users DROP COLUMN notify_email_verify_attempts;
