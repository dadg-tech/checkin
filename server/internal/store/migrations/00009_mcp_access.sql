-- +goose Up
CREATE TABLE mcp_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    digest BLOB NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);
CREATE INDEX mcp_tokens_owner_idx ON mcp_tokens(owner_id, id DESC);

ALTER TABLE odometer_readings ADD COLUMN mcp_request_key TEXT;
CREATE UNIQUE INDEX odometer_readings_mcp_request_key ON odometer_readings(mcp_request_key);

ALTER TABLE car_issues ADD COLUMN mcp_request_key TEXT;
CREATE UNIQUE INDEX car_issues_mcp_request_key ON car_issues(mcp_request_key);

-- +goose Down
DROP INDEX car_issues_mcp_request_key;
ALTER TABLE car_issues DROP COLUMN mcp_request_key;
DROP INDEX odometer_readings_mcp_request_key;
ALTER TABLE odometer_readings DROP COLUMN mcp_request_key;
DROP TABLE mcp_tokens;
