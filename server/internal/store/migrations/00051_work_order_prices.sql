-- +goose Up
-- Only a confirmed work order can attach a breakdown to a paid service log.
-- Revoking club membership keeps the owner's prices private, even on re-entry.
CREATE TABLE work_order_prices (
    car_id INTEGER NOT NULL,
    service_log_id INTEGER NOT NULL,
    operation TEXT NOT NULL,
    labor_kopecks INTEGER NOT NULL CHECK (labor_kopecks > 0),
    materials_kopecks INTEGER NOT NULL CHECK (materials_kopecks >= 0),
    shared_car_id INTEGER REFERENCES bmw_club_consent(car_id) ON DELETE SET NULL,
    PRIMARY KEY (car_id, service_log_id),
    CHECK (shared_car_id IS NULL OR shared_car_id = car_id),
    FOREIGN KEY (car_id, service_log_id)
        REFERENCES service_log_payments(car_id, service_log_id) ON DELETE CASCADE
);
CREATE INDEX work_order_prices_shared_idx ON work_order_prices(shared_car_id) WHERE shared_car_id IS NOT NULL;

-- +goose StatementBegin
CREATE TRIGGER work_order_prices_revoke_car AFTER UPDATE OF variant, city ON bmw_club_consent
WHEN OLD.variant <> NEW.variant OR OLD.city <> NEW.city
BEGIN
    UPDATE work_order_prices SET shared_car_id = NULL WHERE shared_car_id = NEW.car_id;
END;
-- +goose StatementEnd

-- A changed payment invalidates the original price confirmation.
-- +goose StatementBegin
CREATE TRIGGER work_order_prices_revoke_payment AFTER UPDATE OF amount_kopecks, entry_date, category ON expenses
WHEN OLD.amount_kopecks <> NEW.amount_kopecks OR OLD.entry_date <> NEW.entry_date OR OLD.category <> NEW.category
BEGIN
    UPDATE work_order_prices SET shared_car_id = NULL
    WHERE car_id = NEW.car_id AND service_log_id IN (
        SELECT service_log_id FROM service_log_payments WHERE car_id = NEW.car_id AND expense_id = NEW.id
    );
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER work_order_prices_revoke_payment;
DROP TRIGGER work_order_prices_revoke_car;
DROP TABLE work_order_prices;
