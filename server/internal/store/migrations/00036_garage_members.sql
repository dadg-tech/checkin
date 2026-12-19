-- +goose Up
CREATE TABLE garage_members (
    owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    member_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'editor' CHECK (role IN ('editor')),
    created_at TEXT NOT NULL,
    revoked_at TEXT,
    PRIMARY KEY (owner_user_id, member_user_id),
    CHECK (owner_user_id != member_user_id)
);

CREATE INDEX garage_members_active_member ON garage_members(member_user_id) WHERE revoked_at IS NULL;

-- Family invites stay separate from beta_invites: one joins a garage, the other opens a new one.
CREATE TABLE garage_member_invites (
    id INTEGER PRIMARY KEY,
    owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code TEXT NOT NULL UNIQUE,
    request_key TEXT NOT NULL,
    redeemed_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL,
    redeemed_at TEXT,
    revoked_at TEXT,
    UNIQUE (owner_user_id, request_key),
    CHECK ((redeemed_by IS NULL) = (redeemed_at IS NULL))
);

ALTER TABLE expenses ADD COLUMN created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE odometer_readings ADD COLUMN created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE maintenance_items ADD COLUMN created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE service_logs ADD COLUMN created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE car_issues ADD COLUMN created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;

-- +goose Down
ALTER TABLE car_issues DROP COLUMN created_by_user_id;
ALTER TABLE service_logs DROP COLUMN created_by_user_id;
ALTER TABLE maintenance_items DROP COLUMN created_by_user_id;
ALTER TABLE odometer_readings DROP COLUMN created_by_user_id;
ALTER TABLE expenses DROP COLUMN created_by_user_id;
DROP TABLE garage_member_invites;
DROP TABLE garage_members;
