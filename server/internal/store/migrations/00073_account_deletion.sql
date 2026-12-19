-- +goose Up
CREATE TABLE account_deletion_applied (
    digest TEXT PRIMARY KEY
) WITHOUT ROWID;

CREATE TABLE account_deletion_files (
    path TEXT PRIMARY KEY
) WITHOUT ROWID;

-- A redeemed invite remains a guest grant when its creator is erased.
ALTER TABLE beta_invites RENAME TO beta_invites_v72;
CREATE TABLE beta_invites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT UNIQUE NOT NULL,
    creator_id INTEGER REFERENCES users(id),
    request_key TEXT NOT NULL,
    redeemed_by INTEGER UNIQUE REFERENCES users(id),
    created_at TEXT NOT NULL,
    redeemed_at TEXT,
    revoked_at TEXT,
    UNIQUE (creator_id, request_key),
    CHECK (creator_id IS NOT NULL OR redeemed_by IS NOT NULL),
    CHECK ((redeemed_by IS NULL) = (redeemed_at IS NULL)),
    CHECK (revoked_at IS NULL OR redeemed_by IS NULL)
);
INSERT INTO beta_invites SELECT * FROM beta_invites_v72;
DROP TABLE beta_invites_v72;

-- +goose Down
CREATE TEMP TABLE account_deletion_downgrade_guard (
    compatible INTEGER CONSTRAINT cannot_forget_account_deletions CHECK (compatible = 1)
);
INSERT INTO account_deletion_downgrade_guard SELECT NOT EXISTS (SELECT 1 FROM account_deletion_applied);
DROP TABLE account_deletion_downgrade_guard;
ALTER TABLE beta_invites RENAME TO beta_invites_v73;
CREATE TABLE beta_invites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT UNIQUE NOT NULL,
    creator_id INTEGER NOT NULL REFERENCES users(id),
    request_key TEXT NOT NULL,
    redeemed_by INTEGER UNIQUE REFERENCES users(id),
    created_at TEXT NOT NULL,
    redeemed_at TEXT,
    revoked_at TEXT,
    UNIQUE (creator_id, request_key),
    CHECK ((redeemed_by IS NULL) = (redeemed_at IS NULL)),
    CHECK (revoked_at IS NULL OR redeemed_by IS NULL)
);
INSERT INTO beta_invites SELECT * FROM beta_invites_v73;
DROP TABLE beta_invites_v73;
DROP TABLE account_deletion_files;
DROP TABLE account_deletion_applied;
