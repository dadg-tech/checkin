-- +goose Up
-- A transfer can grant guest access without issuing a reusable beta invitation.
ALTER TABLE users ADD COLUMN history_guest_at TEXT;

-- Only the digest of an outstanding link is kept. The sold marker survives an
-- unarchive, but neither party needs access to the other account or car.
CREATE TABLE history_transfers (
    car_id INTEGER PRIMARY KEY REFERENCES cars(id) ON DELETE CASCADE,
    digest BLOB UNIQUE,
    expires_at INTEGER,
    accepted_at TEXT,
    CHECK ((accepted_at IS NULL AND digest IS NOT NULL AND length(digest) = 32 AND expires_at IS NOT NULL)
        OR (accepted_at IS NOT NULL AND digest IS NULL AND expires_at IS NULL))
);

-- +goose StatementBegin
CREATE TRIGGER cars_revoke_history_transfer
AFTER UPDATE OF archived_at ON cars WHEN NEW.archived_at IS NOT NULL
BEGIN
    DELETE FROM history_transfers WHERE car_id = NEW.id AND accepted_at IS NULL;
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER cars_revoke_history_transfer;
DROP TABLE history_transfers;
ALTER TABLE users DROP COLUMN history_guest_at;
