-- +goose Up
ALTER TABLE mcp_tokens RENAME COLUMN scopes TO old_scopes;
ALTER TABLE mcp_tokens ADD COLUMN scopes INTEGER NOT NULL DEFAULT 1 CHECK (scopes BETWEEN 1 AND 4095);
UPDATE mcp_tokens SET scopes = old_scopes;
ALTER TABLE mcp_tokens DROP COLUMN old_scopes;
ALTER TABLE mcp_oauth_codes RENAME COLUMN scopes TO old_scopes;
ALTER TABLE mcp_oauth_codes ADD COLUMN scopes INTEGER NOT NULL DEFAULT 2 CHECK (scopes BETWEEN 1 AND 4095);
UPDATE mcp_oauth_codes SET scopes = old_scopes;
ALTER TABLE mcp_oauth_codes DROP COLUMN old_scopes;

ALTER TABLE mcp_action_receipts ADD COLUMN actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE mcp_action_receipts ADD COLUMN applied_at TEXT;
ALTER TABLE mcp_action_receipts ADD COLUMN operation TEXT;

ALTER TABLE mcp_action_receipts ADD COLUMN result_key TEXT;

-- +goose Down
ALTER TABLE mcp_action_receipts DROP COLUMN result_key;
ALTER TABLE mcp_action_receipts DROP COLUMN operation;
ALTER TABLE mcp_action_receipts DROP COLUMN applied_at;
ALTER TABLE mcp_action_receipts DROP COLUMN actor_id;
DELETE FROM mcp_oauth_codes WHERE scopes > 127;
DELETE FROM mcp_tokens WHERE scopes > 127;
ALTER TABLE mcp_tokens RENAME COLUMN scopes TO old_scopes;
ALTER TABLE mcp_tokens ADD COLUMN scopes INTEGER NOT NULL DEFAULT 1 CHECK (scopes BETWEEN 1 AND 127);
UPDATE mcp_tokens SET scopes = old_scopes;
ALTER TABLE mcp_tokens DROP COLUMN old_scopes;
ALTER TABLE mcp_oauth_codes RENAME COLUMN scopes TO old_scopes;
ALTER TABLE mcp_oauth_codes ADD COLUMN scopes INTEGER NOT NULL DEFAULT 2 CHECK (scopes BETWEEN 1 AND 127);
UPDATE mcp_oauth_codes SET scopes = old_scopes;
ALTER TABLE mcp_oauth_codes DROP COLUMN old_scopes;
