-- +goose Up
ALTER TABLE automation_tokens RENAME COLUMN scope TO old_scope;
ALTER TABLE automation_tokens ADD COLUMN scope TEXT NOT NULL DEFAULT 'fuel' CHECK (scope IN ('fuel', 'odometer', 'watch'));
UPDATE automation_tokens SET scope = old_scope;
ALTER TABLE automation_tokens DROP COLUMN old_scope;

CREATE TABLE watch_submissions (
    token_id INTEGER NOT NULL REFERENCES automation_tokens(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL,
    car_id INTEGER NOT NULL,
    idempotency_key TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'saved', 'cancelled')),
    open INTEGER NOT NULL CHECK (open IN (0, 1)),
    kind TEXT NOT NULL CHECK (kind IN ('expense', 'fuel', 'odometer', 'symptom')),
    payload_hash BLOB NOT NULL,
    payload_json TEXT NOT NULL,
    summary TEXT NOT NULL,
    record_id INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (token_id, idempotency_key),
    FOREIGN KEY (user_id, car_id) REFERENCES cars(user_id, id) ON DELETE CASCADE,
    CHECK (
        (status = 'pending' AND open = 1 AND record_id IS NULL AND payload_json <> '' AND summary <> '' AND length(payload_hash) = 32) OR
        (status = 'saved' AND record_id IS NOT NULL AND payload_json = '' AND length(payload_hash) = 32 AND (open = 1 OR summary = '')) OR
        (status = 'cancelled' AND open = 0 AND record_id IS NULL AND payload_json = '' AND summary = '' AND length(payload_hash) = 0)
    )
) WITHOUT ROWID;

CREATE UNIQUE INDEX watch_submissions_open_token_idx ON watch_submissions(token_id) WHERE open = 1;
CREATE INDEX watch_submissions_car_idx ON watch_submissions(user_id, car_id);

-- +goose Down
DROP INDEX watch_submissions_car_idx;
DROP INDEX watch_submissions_open_token_idx;
DROP TABLE watch_submissions;
DELETE FROM automation_tokens WHERE scope = 'watch';
ALTER TABLE automation_tokens RENAME COLUMN scope TO old_scope;
ALTER TABLE automation_tokens ADD COLUMN scope TEXT NOT NULL DEFAULT 'fuel' CHECK (scope IN ('fuel', 'odometer'));
UPDATE automation_tokens SET scope = old_scope;
ALTER TABLE automation_tokens DROP COLUMN old_scope;
