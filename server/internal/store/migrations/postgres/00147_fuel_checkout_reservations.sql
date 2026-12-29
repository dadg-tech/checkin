-- +goose Up
ALTER TABLE fuel_checkout_orders DROP CONSTRAINT fuel_checkout_orders_provider_external_order_id_key;
DROP INDEX fuel_checkout_orders_idempotency_idx;
CREATE UNIQUE INDEX fuel_checkout_orders_idempotency_idx ON fuel_checkout_orders(car_id, idempotency_key);
CREATE UNIQUE INDEX fuel_checkout_orders_external_idx ON fuel_checkout_orders(provider, external_order_id)
    WHERE external_order_id <> '';

-- +goose Down
DELETE FROM fuel_checkout_orders WHERE external_order_id = '';
DROP INDEX fuel_checkout_orders_external_idx;
ALTER TABLE fuel_checkout_orders ADD UNIQUE (provider, external_order_id);
DROP INDEX fuel_checkout_orders_idempotency_idx;
CREATE INDEX fuel_checkout_orders_idempotency_idx ON fuel_checkout_orders(car_id, idempotency_key);
