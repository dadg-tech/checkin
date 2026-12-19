-- +goose Up
CREATE TABLE bmw_club_consent (
    car_id INTEGER PRIMARY KEY REFERENCES cars(id) ON DELETE CASCADE,
    variant TEXT NOT NULL,
    city TEXT NOT NULL DEFAULT '',
    consented_at TEXT NOT NULL
);
CREATE INDEX bmw_club_cohort ON bmw_club_consent(variant);

-- A different vehicle or owner must never inherit an opt-in.
-- +goose StatementBegin
CREATE TRIGGER bmw_club_reset AFTER UPDATE OF archived_at, user_id, vin, name, spec ON cars
WHEN NEW.archived_at IS NOT NULL OR OLD.user_id <> NEW.user_id
     OR OLD.vin <> NEW.vin OR OLD.name <> NEW.name OR OLD.spec <> NEW.spec
BEGIN
    DELETE FROM bmw_club_consent WHERE car_id = NEW.id;
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER bmw_club_reset;
DROP TABLE bmw_club_consent;
