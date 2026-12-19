-- +goose Up
ALTER TABLE cars ADD COLUMN currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE expenses ADD COLUMN ledger_currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE expenses ADD COLUMN exchange_json TEXT;

-- Club price statistics use one shared RUB cohort. Non-RUB cars cannot join it.
-- +goose StatementBegin
CREATE TRIGGER bmw_club_ledger BEFORE INSERT ON bmw_club_consent
WHEN (SELECT currency FROM cars WHERE id = NEW.car_id) <> 'RUB'
BEGIN
    SELECT RAISE(IGNORE);
END;
-- +goose StatementEnd

-- +goose Down
CREATE TEMP TABLE check_downgrade (safe INTEGER CHECK (safe = 1));
INSERT INTO check_downgrade SELECT NOT EXISTS (SELECT 1 FROM cars WHERE currency <> 'RUB')
    AND NOT EXISTS (SELECT 1 FROM expenses WHERE exchange_json IS NOT NULL);
DROP TABLE check_downgrade;
DROP TRIGGER bmw_club_ledger;
ALTER TABLE expenses DROP COLUMN exchange_json;
ALTER TABLE expenses DROP COLUMN ledger_currency;
ALTER TABLE cars DROP COLUMN currency;
