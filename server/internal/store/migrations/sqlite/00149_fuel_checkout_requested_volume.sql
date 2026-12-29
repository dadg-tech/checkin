-- +goose Up
ALTER TABLE fuel_checkout_orders ADD COLUMN requested_volume_ml INTEGER CHECK (requested_volume_ml > 0);

UPDATE fuel_checkout_orders
SET requested_volume_ml = volume_ml
WHERE status IN ('pending', 'authorized', 'dispensing') AND volume_ml > 0;

-- +goose Down
ALTER TABLE fuel_checkout_orders DROP COLUMN requested_volume_ml;
