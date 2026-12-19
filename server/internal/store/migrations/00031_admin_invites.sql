-- +goose Up
ALTER TABLE beta_invites RENAME TO beta_invites_v30;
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
INSERT INTO beta_invites (code, creator_id, request_key, redeemed_by, created_at, redeemed_at)
SELECT code, creator_id, request_key, redeemed_by, created_at, redeemed_at
FROM beta_invites_v30 ORDER BY rowid;
DROP TABLE beta_invites_v30;

-- +goose Down
-- An older server would accept revoked invitations again.
CREATE TEMP TABLE invite_downgrade_guard (
    compatible INTEGER CONSTRAINT cannot_restore_revoked_invites CHECK (compatible = 1)
);
INSERT INTO invite_downgrade_guard
SELECT NOT EXISTS (SELECT 1 FROM beta_invites WHERE revoked_at IS NOT NULL);
DROP TABLE invite_downgrade_guard;

ALTER TABLE beta_invites RENAME TO beta_invites_v31;
CREATE TABLE beta_invites (
    code TEXT PRIMARY KEY NOT NULL,
    creator_id INTEGER NOT NULL REFERENCES users(id),
    request_key TEXT NOT NULL,
    redeemed_by INTEGER UNIQUE REFERENCES users(id),
    created_at TEXT NOT NULL,
    redeemed_at TEXT,
    UNIQUE (creator_id, request_key),
    CHECK ((redeemed_by IS NULL) = (redeemed_at IS NULL))
);
INSERT INTO beta_invites (code, creator_id, request_key, redeemed_by, created_at, redeemed_at)
SELECT code, creator_id, request_key, redeemed_by, created_at, redeemed_at
FROM beta_invites_v31 ORDER BY id;
DROP TABLE beta_invites_v31;
