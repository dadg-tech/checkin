-- +goose Up
-- Existing participants have not consented to grouping issues by mileage.
ALTER TABLE bmw_club_consent ADD COLUMN issue_mileage_consented_at TEXT;

-- +goose StatementBegin
CREATE TRIGGER club_reset_issue_mileage AFTER UPDATE OF variant, city ON bmw_club_consent
WHEN OLD.variant <> NEW.variant OR OLD.city <> NEW.city
BEGIN
    UPDATE bmw_club_consent SET issue_mileage_consented_at = NULL WHERE car_id = NEW.car_id;
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER club_reset_issue_mileage;
ALTER TABLE bmw_club_consent DROP COLUMN issue_mileage_consented_at;
