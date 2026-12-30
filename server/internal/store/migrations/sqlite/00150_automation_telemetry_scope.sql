-- +goose Up
-- +goose NO TRANSACTION
PRAGMA foreign_keys=OFF;
BEGIN IMMEDIATE;
CREATE TABLE automation_tokens_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    car_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    digest BLOB NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    scope TEXT NOT NULL DEFAULT 'fuel' CHECK (scope IN ('fuel', 'odometer', 'watch', 'notice', 'widget', 'telemetry')),
    last_used_at INTEGER,
    FOREIGN KEY (user_id, car_id) REFERENCES cars(user_id, id) ON DELETE CASCADE
);
INSERT INTO automation_tokens_new (id, user_id, car_id, name, digest, created_at, expires_at, scope, last_used_at)
SELECT id, user_id, car_id, name, digest, created_at, expires_at, scope, last_used_at FROM automation_tokens;
DROP TABLE automation_tokens;
ALTER TABLE automation_tokens_new RENAME TO automation_tokens;
CREATE INDEX automation_tokens_car_idx ON automation_tokens(user_id, car_id, id DESC);
COMMIT;
PRAGMA foreign_keys=ON;

-- +goose Down
-- +goose NO TRANSACTION
PRAGMA foreign_keys=OFF;
BEGIN IMMEDIATE;
DELETE FROM automation_tokens WHERE scope = 'telemetry';
CREATE TABLE automation_tokens_old (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    car_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    digest BLOB NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    scope TEXT NOT NULL DEFAULT 'fuel' CHECK (scope IN ('fuel', 'odometer', 'watch', 'notice', 'widget')),
    last_used_at INTEGER,
    FOREIGN KEY (user_id, car_id) REFERENCES cars(user_id, id) ON DELETE CASCADE
);
INSERT INTO automation_tokens_old (id, user_id, car_id, name, digest, created_at, expires_at, scope, last_used_at)
SELECT id, user_id, car_id, name, digest, created_at, expires_at, scope, last_used_at FROM automation_tokens;
DROP TABLE automation_tokens;
ALTER TABLE automation_tokens_old RENAME TO automation_tokens;
CREATE INDEX automation_tokens_car_idx ON automation_tokens(user_id, car_id, id DESC);
COMMIT;
PRAGMA foreign_keys=ON;
