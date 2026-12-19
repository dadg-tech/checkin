-- +goose Up
DELETE FROM sessions;
ALTER TABLE users ADD COLUMN session_epoch INTEGER NOT NULL DEFAULT 0;
CREATE TABLE miniapp_exchanges (
    digest BLOB PRIMARY KEY,
    expires_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX miniapp_exchanges_expiry ON miniapp_exchanges(expires_at);

-- +goose Down
DELETE FROM sessions;
DROP TABLE miniapp_exchanges;
ALTER TABLE users DROP COLUMN session_epoch;
