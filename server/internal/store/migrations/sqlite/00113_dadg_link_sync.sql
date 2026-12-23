-- +goose Up
ALTER TABLE dadg_identities ADD COLUMN link_id TEXT NOT NULL DEFAULT '';
ALTER TABLE dadg_identities ADD COLUMN link_generation INTEGER NOT NULL DEFAULT 0;
ALTER TABLE dadg_oidc_transactions ADD COLUMN local_auth_time INTEGER NOT NULL DEFAULT 0;
ALTER TABLE dadg_oidc_transactions ADD COLUMN session_epoch INTEGER NOT NULL DEFAULT 0;

CREATE TABLE dadg_link_handoffs (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    return_to TEXT NOT NULL DEFAULT '/',
    local_auth_time INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    session_epoch INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX dadg_link_handoffs_expires_idx ON dadg_link_handoffs(expires_at);

CREATE TABLE dadg_link_confirmations (
    state TEXT PRIMARY KEY,
    browser_key TEXT NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    return_to TEXT NOT NULL DEFAULT '/',
    from_handoff INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER NOT NULL,
    session_epoch INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX dadg_link_confirmations_expires_idx ON dadg_link_confirmations(expires_at);

CREATE TABLE dadg_link_proof_jtis (
    issuer TEXT NOT NULL,
    jti TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (issuer, jti)
);

CREATE INDEX dadg_link_proof_jtis_expires_idx ON dadg_link_proof_jtis(expires_at);

-- +goose Down
DROP TABLE dadg_link_proof_jtis;
DROP TABLE dadg_link_confirmations;
DROP TABLE dadg_link_handoffs;
ALTER TABLE dadg_oidc_transactions DROP COLUMN session_epoch;
ALTER TABLE dadg_oidc_transactions DROP COLUMN local_auth_time;
ALTER TABLE dadg_identities DROP COLUMN link_generation;
ALTER TABLE dadg_identities DROP COLUMN link_id;
