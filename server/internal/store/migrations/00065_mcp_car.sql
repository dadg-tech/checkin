-- +goose Up
-- Keep every existing grant unchanged. Bit 32 is an explicit owner opt-in.
ALTER TABLE mcp_tokens RENAME COLUMN scopes TO old_scopes;
ALTER TABLE mcp_tokens ADD COLUMN scopes INTEGER NOT NULL DEFAULT 1 CHECK (scopes BETWEEN 1 AND 63);
UPDATE mcp_tokens SET scopes = old_scopes;
ALTER TABLE mcp_tokens DROP COLUMN old_scopes;
ALTER TABLE mcp_oauth_codes RENAME COLUMN scopes TO old_scopes;
ALTER TABLE mcp_oauth_codes ADD COLUMN scopes INTEGER NOT NULL DEFAULT 2 CHECK (scopes BETWEEN 1 AND 63);
UPDATE mcp_oauth_codes SET scopes = old_scopes;
ALTER TABLE mcp_oauth_codes DROP COLUMN old_scopes;

CREATE TABLE mcp_cover_uploads (
    digest BLOB PRIMARY KEY,
    token_id INTEGER NOT NULL REFERENCES mcp_tokens(id) ON DELETE CASCADE,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    file_hash BLOB NOT NULL,
    request_key TEXT NOT NULL,
    previous_path TEXT,
    expires_at INTEGER NOT NULL,
    UNIQUE (token_id, car_id)
) WITHOUT ROWID;

-- +goose Down
DROP TABLE mcp_cover_uploads;
DELETE FROM mcp_oauth_codes WHERE scopes > 31;
DELETE FROM mcp_tokens WHERE scopes > 31;
ALTER TABLE mcp_oauth_codes RENAME COLUMN scopes TO old_scopes;
ALTER TABLE mcp_oauth_codes ADD COLUMN scopes INTEGER NOT NULL DEFAULT 2 CHECK (scopes BETWEEN 1 AND 31);
UPDATE mcp_oauth_codes SET scopes = old_scopes;
ALTER TABLE mcp_oauth_codes DROP COLUMN old_scopes;
ALTER TABLE mcp_tokens RENAME COLUMN scopes TO old_scopes;
ALTER TABLE mcp_tokens ADD COLUMN scopes INTEGER NOT NULL DEFAULT 1 CHECK (scopes BETWEEN 1 AND 31);
UPDATE mcp_tokens SET scopes = old_scopes;
ALTER TABLE mcp_tokens DROP COLUMN old_scopes;
