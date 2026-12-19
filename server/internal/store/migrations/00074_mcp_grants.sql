-- +goose Up
-- Older grants and pending codes have no vehicle consent.
DELETE FROM mcp_tokens WHERE oauth_client IS NOT NULL;
DELETE FROM mcp_oauth_codes;
ALTER TABLE mcp_oauth_codes ADD COLUMN token_id INTEGER REFERENCES mcp_tokens(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX mcp_oauth_grant ON mcp_oauth_codes(token_id);
CREATE TABLE mcp_oauth_cars (
    code_digest BLOB NOT NULL REFERENCES mcp_oauth_codes(digest) ON DELETE CASCADE,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    PRIMARY KEY (code_digest, car_id)
) WITHOUT ROWID;
CREATE INDEX mcp_oauth_car ON mcp_oauth_cars(car_id);

-- +goose Down
DELETE FROM mcp_tokens WHERE oauth_client IS NOT NULL;
DELETE FROM mcp_oauth_codes;
DROP TABLE mcp_oauth_cars;
DROP INDEX mcp_oauth_grant;
ALTER TABLE mcp_oauth_codes DROP COLUMN token_id;
