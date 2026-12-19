-- +goose Up
ALTER TABLE mcp_tokens RENAME COLUMN scopes TO old_scopes;
ALTER TABLE mcp_tokens ADD COLUMN scopes INTEGER NOT NULL DEFAULT 1 CHECK (scopes BETWEEN 1 AND 31);
UPDATE mcp_tokens SET scopes = old_scopes;
ALTER TABLE mcp_tokens DROP COLUMN old_scopes;
ALTER TABLE mcp_tokens ADD COLUMN last_used_at INTEGER;
ALTER TABLE mcp_tokens ADD COLUMN access_expires_at INTEGER;
ALTER TABLE mcp_tokens ADD COLUMN oauth_client TEXT;
ALTER TABLE mcp_tokens ADD COLUMN refresh_digest BLOB;
CREATE UNIQUE INDEX mcp_refresh_idx ON mcp_tokens(refresh_digest) WHERE refresh_digest IS NOT NULL;

CREATE TABLE mcp_oauth_codes (
    digest BLOB PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id TEXT NOT NULL,
    challenge TEXT NOT NULL,
    scopes INTEGER NOT NULL CHECK (scopes BETWEEN 1 AND 31),
    expires_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE mcp_used_refresh (
    digest BLOB PRIMARY KEY,
    token_id INTEGER NOT NULL REFERENCES mcp_tokens(id) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE INDEX mcp_used_refresh_token ON mcp_used_refresh(token_id);

-- +goose Down
DROP TABLE mcp_used_refresh;
DROP TABLE mcp_oauth_codes;
DELETE FROM mcp_tokens WHERE scopes > 15 OR oauth_client IS NOT NULL;
DROP INDEX mcp_refresh_idx;
ALTER TABLE mcp_tokens DROP COLUMN refresh_digest;
ALTER TABLE mcp_tokens DROP COLUMN oauth_client;
ALTER TABLE mcp_tokens DROP COLUMN access_expires_at;
ALTER TABLE mcp_tokens DROP COLUMN last_used_at;
ALTER TABLE mcp_tokens RENAME COLUMN scopes TO old_scopes;
ALTER TABLE mcp_tokens ADD COLUMN scopes INTEGER NOT NULL DEFAULT 1 CHECK (scopes BETWEEN 1 AND 15);
UPDATE mcp_tokens SET scopes = old_scopes;
ALTER TABLE mcp_tokens DROP COLUMN old_scopes;
