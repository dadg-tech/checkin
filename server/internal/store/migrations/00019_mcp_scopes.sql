-- +goose Up
-- Bit 1 is the original append-only set. Old clients must not gain history access.
ALTER TABLE mcp_tokens ADD COLUMN scopes INTEGER NOT NULL DEFAULT 1 CHECK (scopes BETWEEN 1 AND 15);
UPDATE telegram_chat_state SET menu_configured_at = NULL;

-- +goose Down
-- A pre-scopes server must never turn read-only access into write access.
DELETE FROM mcp_tokens WHERE scopes <> 1;
ALTER TABLE mcp_tokens DROP COLUMN scopes;
UPDATE telegram_chat_state SET menu_configured_at = NULL;
