-- +goose Up
ALTER TABLE mcp_tokens RENAME COLUMN scopes TO old_scopes;
ALTER TABLE mcp_tokens ADD COLUMN scopes INTEGER NOT NULL DEFAULT 1 CHECK (scopes BETWEEN 1 AND 127);
UPDATE mcp_tokens SET scopes = old_scopes;
ALTER TABLE mcp_tokens DROP COLUMN old_scopes;
ALTER TABLE mcp_oauth_codes RENAME COLUMN scopes TO old_scopes;
ALTER TABLE mcp_oauth_codes ADD COLUMN scopes INTEGER NOT NULL DEFAULT 2 CHECK (scopes BETWEEN 1 AND 127);
UPDATE mcp_oauth_codes SET scopes = old_scopes;
ALTER TABLE mcp_oauth_codes DROP COLUMN old_scopes;

CREATE TABLE mcp_user_action_receipts (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    request_key TEXT NOT NULL,
    request_digest BLOB NOT NULL,
    result_id INTEGER NOT NULL,
    PRIMARY KEY (user_id, request_key)
) WITHOUT ROWID;

-- +goose Down
DROP TABLE mcp_user_action_receipts;
DELETE FROM mcp_oauth_codes WHERE scopes > 63;
DELETE FROM mcp_tokens WHERE scopes > 63;
ALTER TABLE mcp_oauth_codes RENAME COLUMN scopes TO old_scopes;
ALTER TABLE mcp_oauth_codes ADD COLUMN scopes INTEGER NOT NULL DEFAULT 2 CHECK (scopes BETWEEN 1 AND 63);
UPDATE mcp_oauth_codes SET scopes = old_scopes;
ALTER TABLE mcp_oauth_codes DROP COLUMN old_scopes;
ALTER TABLE mcp_tokens RENAME COLUMN scopes TO old_scopes;
ALTER TABLE mcp_tokens ADD COLUMN scopes INTEGER NOT NULL DEFAULT 1 CHECK (scopes BETWEEN 1 AND 63);
UPDATE mcp_tokens SET scopes = old_scopes;
ALTER TABLE mcp_tokens DROP COLUMN old_scopes;
