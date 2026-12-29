-- +goose Up
DROP TRIGGER IF EXISTS family_menu_insert;
DROP TRIGGER IF EXISTS family_menu_update;
DROP TRIGGER IF EXISTS family_menu_archive;
DROP VIEW IF EXISTS garage_members;

CREATE TABLE car_members_new (
    owner_user_id INTEGER NOT NULL,
    car_id INTEGER NOT NULL,
    member_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'editor' CHECK (role IN ('editor', 'fuel_only', 'viewer')),
    created_at TEXT NOT NULL,
    revoked_at TEXT,
    PRIMARY KEY (owner_user_id, member_user_id, car_id),
    FOREIGN KEY (owner_user_id, car_id) REFERENCES cars(user_id, id) ON DELETE CASCADE,
    CHECK (owner_user_id != member_user_id)
);

INSERT INTO car_members_new (owner_user_id, car_id, member_user_id, role, created_at, revoked_at)
SELECT owner_user_id, car_id, member_user_id, role, created_at, revoked_at FROM car_members;

DROP TABLE car_members;
ALTER TABLE car_members_new RENAME TO car_members;
CREATE INDEX car_members_active_member ON car_members(member_user_id, car_id) WHERE revoked_at IS NULL;
CREATE VIEW garage_members AS
SELECT owner_user_id, member_user_id, role, created_at, revoked_at FROM car_members WHERE 0;

-- +goose StatementBegin
CREATE TRIGGER family_menu_insert AFTER INSERT ON car_members
BEGIN
    UPDATE telegram_chat_state SET menu_configured_at = NULL
    WHERE chat_id = (SELECT telegram_id FROM users WHERE id = NEW.member_user_id);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER family_menu_update AFTER UPDATE OF revoked_at, role ON car_members
BEGIN
    UPDATE telegram_chat_state SET menu_configured_at = NULL
    WHERE chat_id = (SELECT telegram_id FROM users WHERE id = NEW.member_user_id);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER family_menu_archive AFTER UPDATE OF archived_at ON cars
WHEN (OLD.archived_at IS NULL) <> (NEW.archived_at IS NULL)
BEGIN
    UPDATE telegram_chat_state SET menu_configured_at = NULL
    WHERE chat_id IN (
        SELECT telegram_id FROM users WHERE id = NEW.user_id
        UNION ALL
        SELECT u.telegram_id FROM car_members m JOIN users u ON u.id = m.member_user_id
        WHERE m.owner_user_id = NEW.user_id AND m.car_id = NEW.id AND m.revoked_at IS NULL
    );
END;
-- +goose StatementEnd

CREATE TABLE _garage_member_invites_seq (seq INTEGER NOT NULL);
INSERT INTO _garage_member_invites_seq (seq)
SELECT COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'garage_member_invites'), 0);

DROP TRIGGER IF EXISTS cars_revoke_family_invites;
CREATE TABLE garage_member_invites_old (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    car_id INTEGER,
    code TEXT NOT NULL UNIQUE,
    request_key TEXT NOT NULL,
    redeemed_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL,
    redeemed_at TEXT,
    revoked_at TEXT,
    role TEXT NOT NULL DEFAULT 'editor' CHECK (role IN ('editor', 'fuel_only', 'viewer')),
    FOREIGN KEY (owner_user_id, car_id) REFERENCES cars(user_id, id) ON DELETE CASCADE,
    UNIQUE (owner_user_id, car_id, request_key),
    CHECK ((redeemed_by IS NULL) = (redeemed_at IS NULL)),
    CHECK (car_id IS NOT NULL OR redeemed_at IS NOT NULL OR revoked_at IS NOT NULL)
);

INSERT INTO garage_member_invites_old (id, owner_user_id, car_id, code, request_key, redeemed_by, created_at, redeemed_at, revoked_at, role)
SELECT id, owner_user_id, car_id, code, request_key, redeemed_by, created_at, redeemed_at, revoked_at, role FROM garage_member_invites;

DROP TABLE garage_member_invites;
ALTER TABLE garage_member_invites_old RENAME TO garage_member_invites;
DELETE FROM sqlite_sequence WHERE name IN ('garage_member_invites', 'garage_member_invites_old');
INSERT INTO sqlite_sequence (name, seq)
SELECT 'garage_member_invites', MAX(seq) FROM (
    SELECT seq FROM _garage_member_invites_seq
    UNION ALL
    SELECT COALESCE(MAX(id), 0) AS seq FROM garage_member_invites
);
DROP TABLE _garage_member_invites_seq;

-- +goose StatementBegin
CREATE TRIGGER cars_revoke_family_invites
AFTER UPDATE OF archived_at ON cars WHEN NEW.archived_at IS NOT NULL
BEGIN
    UPDATE garage_member_invites SET revoked_at = NEW.archived_at
    WHERE owner_user_id = NEW.user_id AND car_id = NEW.id AND redeemed_at IS NULL AND revoked_at IS NULL;
END;
-- +goose StatementEnd

ALTER TABLE maintenance_items ADD COLUMN assigned_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX maintenance_items_assigned_user ON maintenance_items(assigned_user_id) WHERE assigned_user_id IS NOT NULL;

-- +goose StatementBegin
CREATE TRIGGER schedule_assignee_change
AFTER UPDATE OF telegram_id, notify_due_soon, notify_overdue ON users
WHEN OLD.telegram_id IS DISTINCT FROM NEW.telegram_id
    OR OLD.notify_due_soon <> NEW.notify_due_soon OR OLD.notify_overdue <> NEW.notify_overdue
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE next_run_at IS DISTINCT FROM 0 AND car_id IN (
        SELECT car_id FROM maintenance_items WHERE assigned_user_id = NEW.id
    );
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER schedule_assignee_change;
DROP INDEX maintenance_items_assigned_user;
ALTER TABLE maintenance_items DROP COLUMN assigned_user_id;

UPDATE garage_member_invites SET revoked_at = COALESCE(revoked_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
WHERE role = 'viewer' AND redeemed_at IS NULL;

UPDATE car_members SET revoked_at = COALESCE(revoked_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
WHERE role = 'viewer';

CREATE TABLE _garage_member_invites_seq (seq INTEGER NOT NULL);
INSERT INTO _garage_member_invites_seq (seq)
SELECT COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'garage_member_invites'), 0);

DROP TRIGGER IF EXISTS cars_revoke_family_invites;
CREATE TABLE garage_member_invites_old (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    car_id INTEGER,
    code TEXT NOT NULL UNIQUE,
    request_key TEXT NOT NULL,
    redeemed_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL,
    redeemed_at TEXT,
    revoked_at TEXT,
    role TEXT NOT NULL DEFAULT 'editor' CHECK (role IN ('editor', 'fuel_only')),
    FOREIGN KEY (owner_user_id, car_id) REFERENCES cars(user_id, id) ON DELETE CASCADE,
    UNIQUE (owner_user_id, car_id, request_key),
    CHECK ((redeemed_by IS NULL) = (redeemed_at IS NULL)),
    CHECK (car_id IS NOT NULL OR redeemed_at IS NOT NULL OR revoked_at IS NOT NULL)
);

INSERT INTO garage_member_invites_old (id, owner_user_id, car_id, code, request_key, redeemed_by, created_at, redeemed_at, revoked_at, role)
SELECT id, owner_user_id, car_id, code, request_key, redeemed_by, created_at, redeemed_at, revoked_at, CASE WHEN role = 'viewer' THEN 'fuel_only' ELSE role END FROM garage_member_invites;

DROP TABLE garage_member_invites;
ALTER TABLE garage_member_invites_old RENAME TO garage_member_invites;
DELETE FROM sqlite_sequence WHERE name IN ('garage_member_invites', 'garage_member_invites_old');
INSERT INTO sqlite_sequence (name, seq)
SELECT 'garage_member_invites', MAX(seq) FROM (
    SELECT seq FROM _garage_member_invites_seq
    UNION ALL
    SELECT COALESCE(MAX(id), 0) AS seq FROM garage_member_invites
);
DROP TABLE _garage_member_invites_seq;

-- +goose StatementBegin
CREATE TRIGGER cars_revoke_family_invites
AFTER UPDATE OF archived_at ON cars WHEN NEW.archived_at IS NOT NULL
BEGIN
    UPDATE garage_member_invites SET revoked_at = NEW.archived_at
    WHERE owner_user_id = NEW.user_id AND car_id = NEW.id AND redeemed_at IS NULL AND revoked_at IS NULL;
END;
-- +goose StatementEnd

DROP TRIGGER IF EXISTS family_menu_insert;
DROP TRIGGER IF EXISTS family_menu_update;
DROP TRIGGER IF EXISTS family_menu_archive;
DROP VIEW IF EXISTS garage_members;

CREATE TABLE car_members_new (
    owner_user_id INTEGER NOT NULL,
    car_id INTEGER NOT NULL,
    member_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'editor' CHECK (role IN ('editor', 'fuel_only')),
    created_at TEXT NOT NULL,
    revoked_at TEXT,
    PRIMARY KEY (owner_user_id, member_user_id, car_id),
    FOREIGN KEY (owner_user_id, car_id) REFERENCES cars(user_id, id) ON DELETE CASCADE,
    CHECK (owner_user_id != member_user_id)
);

INSERT INTO car_members_new (owner_user_id, car_id, member_user_id, role, created_at, revoked_at)
SELECT owner_user_id, car_id, member_user_id, role, created_at, revoked_at FROM car_members WHERE role <> 'viewer';

DROP TABLE car_members;
ALTER TABLE car_members_new RENAME TO car_members;
CREATE INDEX car_members_active_member ON car_members(member_user_id, car_id) WHERE revoked_at IS NULL;
CREATE VIEW garage_members AS
SELECT owner_user_id, member_user_id, role, created_at, revoked_at FROM car_members WHERE 0;

-- +goose StatementBegin
CREATE TRIGGER family_menu_insert AFTER INSERT ON car_members
BEGIN
    UPDATE telegram_chat_state SET menu_configured_at = NULL
    WHERE chat_id = (SELECT telegram_id FROM users WHERE id = NEW.member_user_id);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER family_menu_update AFTER UPDATE OF revoked_at ON car_members
BEGIN
    UPDATE telegram_chat_state SET menu_configured_at = NULL
    WHERE chat_id = (SELECT telegram_id FROM users WHERE id = NEW.member_user_id);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER family_menu_archive AFTER UPDATE OF archived_at ON cars
WHEN (OLD.archived_at IS NULL) <> (NEW.archived_at IS NULL)
BEGIN
    UPDATE telegram_chat_state SET menu_configured_at = NULL
    WHERE chat_id IN (
        SELECT telegram_id FROM users WHERE id = NEW.user_id
        UNION ALL
        SELECT u.telegram_id FROM car_members m JOIN users u ON u.id = m.member_user_id
        WHERE m.owner_user_id = NEW.user_id AND m.car_id = NEW.id AND m.revoked_at IS NULL
    );
END;
-- +goose StatementEnd
