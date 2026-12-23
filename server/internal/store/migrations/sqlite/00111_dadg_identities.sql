-- +goose Up
CREATE TABLE dadg_identities (
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (issuer, subject),
    UNIQUE (user_id, issuer)
);

CREATE INDEX dadg_identities_user_idx ON dadg_identities(user_id);

CREATE TABLE dadg_oidc_transactions (
    state TEXT PRIMARY KEY,
    browser_key TEXT NOT NULL,
    nonce TEXT NOT NULL,
    verifier TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);

CREATE INDEX dadg_oidc_transactions_expires_idx ON dadg_oidc_transactions(expires_at);

-- +goose Down
DROP TABLE dadg_oidc_transactions;
DROP TABLE dadg_identities;
