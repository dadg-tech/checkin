-- +goose Up
CREATE TABLE privacy_consents (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    version TEXT NOT NULL,
    accepted_at TEXT NOT NULL,
    PRIMARY KEY (user_id, version)
) WITHOUT ROWID;

-- +goose Down
DROP TABLE privacy_consents;
