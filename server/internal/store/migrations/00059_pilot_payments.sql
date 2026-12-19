-- +goose Up
-- service_log_payments keeps a single primary receipt for each job, including
-- work orders that reference its key. A pilot visit may have more receipts.
CREATE TABLE pilot_additional_payments (
    car_id INTEGER NOT NULL,
    service_log_id INTEGER NOT NULL,
    expense_id INTEGER NOT NULL,
    PRIMARY KEY (car_id, expense_id),
    FOREIGN KEY (car_id, service_log_id) REFERENCES service_logs(car_id, id) ON DELETE CASCADE,
    FOREIGN KEY (car_id, expense_id) REFERENCES expenses(car_id, id) ON DELETE CASCADE
);
CREATE INDEX pilot_additional_payments_log ON pilot_additional_payments(car_id, service_log_id);

-- All payment guards must protect both the primary and the other receipts.
CREATE VIEW service_payment_links AS
    SELECT car_id, service_log_id, expense_id FROM service_log_payments
    UNION ALL
    SELECT car_id, service_log_id, expense_id FROM pilot_additional_payments;

-- A receipt can be deleted independently of its visit. Preserve a primary
-- link for existing history and service-map readers while any payments remain.
-- +goose StatementBegin
CREATE TRIGGER pilot_promote_payment AFTER DELETE ON service_log_payments
WHEN EXISTS (SELECT 1 FROM pilot_additional_payments WHERE car_id=OLD.car_id AND service_log_id=OLD.service_log_id)
 AND EXISTS (SELECT 1 FROM service_logs WHERE car_id=OLD.car_id AND id=OLD.service_log_id)
BEGIN
    INSERT INTO service_log_payments(car_id, service_log_id, expense_id)
        SELECT car_id, service_log_id, expense_id FROM pilot_additional_payments
        WHERE car_id=OLD.car_id AND service_log_id=OLD.service_log_id ORDER BY expense_id LIMIT 1;
    DELETE FROM pilot_additional_payments WHERE car_id=OLD.car_id AND expense_id=(
        SELECT expense_id FROM service_log_payments WHERE car_id=OLD.car_id AND service_log_id=OLD.service_log_id
    );
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER pilot_promote_payment;
DROP VIEW service_payment_links;
DROP TABLE pilot_additional_payments;
