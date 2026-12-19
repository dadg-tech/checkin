-- +goose Up
CREATE TABLE car_members (
    owner_user_id INTEGER NOT NULL,
    car_id INTEGER NOT NULL,
    member_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'editor' CHECK (role = 'editor'),
    created_at TEXT NOT NULL,
    revoked_at TEXT,
    PRIMARY KEY (owner_user_id, member_user_id, car_id),
    FOREIGN KEY (owner_user_id, car_id) REFERENCES cars(user_id, id) ON DELETE CASCADE,
    CHECK (owner_user_id != member_user_id)
);
CREATE INDEX car_members_active_member ON car_members(member_user_id, car_id) WHERE revoked_at IS NULL;

-- Snapshot existing access, including the archive. Later cars need their own grants.
INSERT INTO car_members (owner_user_id, car_id, member_user_id, role, created_at, revoked_at)
SELECT m.owner_user_id, c.id, m.member_user_id, m.role, m.created_at, m.revoked_at
FROM garage_members m JOIN cars c ON c.user_id = m.owner_user_id;
DROP TABLE garage_members;

-- A family chat's user_id is the selected car's owner. Its chat_id always
-- identifies the sender, even when they are looking at another garage.
UPDATE telegram_chat_state SET menu_configured_at = NULL
WHERE chat_id IN (SELECT u.telegram_id FROM users u JOIN car_members m ON m.member_user_id = u.id);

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

-- +goose StatementBegin
CREATE TRIGGER family_menu_new_car AFTER INSERT ON cars WHEN NEW.archived_at IS NULL
BEGIN
    UPDATE telegram_chat_state SET menu_configured_at = NULL
    WHERE chat_id = (SELECT telegram_id FROM users WHERE id = NEW.user_id);
END;
-- +goose StatementEnd

-- A previous binary started during a rollback can still list personal cars, but
-- must never interpret a single-car grant as access to the whole garage.
CREATE VIEW garage_members AS
SELECT owner_user_id, member_user_id, role, created_at, revoked_at FROM car_members WHERE 0;

ALTER TABLE garage_member_invites RENAME TO garage_member_invites_v47;
CREATE TABLE garage_member_invites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    car_id INTEGER,
    code TEXT NOT NULL UNIQUE,
    request_key TEXT NOT NULL,
    redeemed_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL,
    redeemed_at TEXT,
    revoked_at TEXT,
    FOREIGN KEY (owner_user_id, car_id) REFERENCES cars(user_id, id) ON DELETE CASCADE,
    UNIQUE (owner_user_id, car_id, request_key),
    CHECK ((redeemed_by IS NULL) = (redeemed_at IS NULL)),
    CHECK (car_id IS NOT NULL OR redeemed_at IS NOT NULL OR revoked_at IS NOT NULL)
);

-- Keep old codes and their history. Only a sole active car is unambiguous.
INSERT INTO garage_member_invites
    (id, owner_user_id, car_id, code, request_key, redeemed_by, created_at, redeemed_at, revoked_at)
SELECT i.id, i.owner_user_id, c.id, i.code, i.request_key, i.redeemed_by, i.created_at, i.redeemed_at,
       CASE WHEN c.id IS NULL AND i.redeemed_at IS NULL AND i.revoked_at IS NULL
            THEN strftime('%Y-%m-%dT%H:%M:%SZ', 'now') ELSE i.revoked_at END
FROM garage_member_invites_v47 i
LEFT JOIN (
    SELECT user_id, MIN(id) AS id FROM cars WHERE archived_at IS NULL GROUP BY user_id HAVING COUNT(*) = 1
) c ON c.user_id = i.owner_user_id AND i.redeemed_at IS NULL AND i.revoked_at IS NULL;
DROP TABLE garage_member_invites_v47;

-- +goose StatementBegin
CREATE TRIGGER cars_revoke_family_invites
AFTER UPDATE OF archived_at ON cars WHEN NEW.archived_at IS NOT NULL
BEGIN
    UPDATE garage_member_invites SET revoked_at = NEW.archived_at
    WHERE owner_user_id = NEW.user_id AND car_id = NEW.id AND redeemed_at IS NULL AND revoked_at IS NULL;
END;
-- +goose StatementEnd

-- +goose Down
-- The old schema cannot express restricted access. Never widen a grant on rollback.
CREATE TEMP TABLE family_downgrade_guard (
    compatible INTEGER CONSTRAINT revoke_car_grants_before_downgrade CHECK (compatible = 1)
);
INSERT INTO family_downgrade_guard
SELECT NOT EXISTS (SELECT 1 FROM car_members WHERE revoked_at IS NULL)
   AND NOT EXISTS (SELECT 1 FROM garage_member_invites WHERE revoked_at IS NULL AND redeemed_at IS NULL);
DROP TABLE family_downgrade_guard;

DROP TRIGGER cars_revoke_family_invites;
DROP TRIGGER family_menu_new_car;
DROP TRIGGER family_menu_archive;
DROP VIEW garage_members;
CREATE TABLE garage_members (
    owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    member_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'editor' CHECK (role = 'editor'),
    created_at TEXT NOT NULL,
    revoked_at TEXT,
    PRIMARY KEY (owner_user_id, member_user_id),
    CHECK (owner_user_id != member_user_id)
);
CREATE INDEX garage_members_active_member ON garage_members(member_user_id) WHERE revoked_at IS NULL;
INSERT INTO garage_members (owner_user_id, member_user_id, created_at, revoked_at)
SELECT owner_user_id, member_user_id, MIN(created_at), MAX(revoked_at)
FROM car_members GROUP BY owner_user_id, member_user_id;
DROP TABLE car_members;

ALTER TABLE garage_member_invites RENAME TO garage_member_invites_v48;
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
INSERT INTO garage_member_invites
    (id, owner_user_id, code, request_key, redeemed_by, created_at, redeemed_at, revoked_at)
SELECT id, owner_user_id, code, 'retired:' || id, redeemed_by, created_at, redeemed_at, revoked_at
FROM garage_member_invites_v48;
DROP TABLE garage_member_invites_v48;
