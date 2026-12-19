-- +goose Up
CREATE TABLE dossier_shares (
    car_id INTEGER PRIMARY KEY REFERENCES cars(id) ON DELETE CASCADE,
    token TEXT NOT NULL UNIQUE CHECK (length(token) = 43),
    created_at TEXT NOT NULL
);

-- Restoring an archived car must never re-enable an old public URL.
-- +goose StatementBegin
CREATE TRIGGER cars_revoke_dossier
AFTER UPDATE OF archived_at ON cars WHEN NEW.archived_at IS NOT NULL
BEGIN
    DELETE FROM dossier_shares WHERE car_id = NEW.id;
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER cars_revoke_dossier;
DROP TABLE dossier_shares;
