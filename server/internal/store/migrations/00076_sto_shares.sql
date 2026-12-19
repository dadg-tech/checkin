-- +goose Up
-- A separate expiring link for a service shop. Only the selected records are
-- stored; costs, comments and the rest of the history stay private.
CREATE TABLE sto_shares (
    car_id INTEGER PRIMARY KEY REFERENCES cars(id) ON DELETE CASCADE,
    digest BLOB NOT NULL UNIQUE CHECK (length(digest) = 32),
    selection TEXT NOT NULL CHECK (json_valid(selection) AND json_type(selection) = 'object'),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    CHECK (expires_at > created_at)
);

-- Restoring an archived car must never re-enable an old shop URL.
-- +goose StatementBegin
CREATE TRIGGER cars_revoke_sto_share
AFTER UPDATE OF archived_at ON cars WHEN NEW.archived_at IS NOT NULL
BEGIN
    DELETE FROM sto_shares WHERE car_id = NEW.id;
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER cars_revoke_sto_share;
DROP TABLE sto_shares;
