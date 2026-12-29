-- +goose Up
ALTER TABLE fuel_checkout_orders DROP CONSTRAINT fuel_checkout_orders_provider_external_order_id_key;
UPDATE fuel_checkout_orders
SET external_order_id = ''
WHERE external_order_id = 'pending-reservation:' || id;

-- Keep the first order for each legacy key. If a generated key already
-- exists, repeat the suffix until the key is free for this car.
WITH RECURSIVE legacy_keys (id, car_id, candidate) AS (
    SELECT orders.id, orders.car_id, orders.idempotency_key || ':legacy:' || orders.id
    FROM fuel_checkout_orders AS orders
    WHERE EXISTS (
        SELECT 1 FROM fuel_checkout_orders AS earlier
        WHERE earlier.car_id = orders.car_id AND earlier.idempotency_key = orders.idempotency_key
            AND earlier.id < orders.id
    )
    UNION ALL
    SELECT id, car_id, candidate || ':legacy:' || id
    FROM legacy_keys
    WHERE EXISTS (
        SELECT 1 FROM fuel_checkout_orders AS existing
        WHERE existing.car_id = legacy_keys.car_id AND existing.idempotency_key = legacy_keys.candidate
    )
)
UPDATE fuel_checkout_orders
SET idempotency_key = legacy_keys.candidate
FROM legacy_keys
WHERE fuel_checkout_orders.id = legacy_keys.id
    AND NOT EXISTS (
        SELECT 1 FROM fuel_checkout_orders AS existing
        WHERE existing.car_id = legacy_keys.car_id AND existing.idempotency_key = legacy_keys.candidate
    );

DROP INDEX fuel_checkout_orders_idempotency_idx;
CREATE UNIQUE INDEX fuel_checkout_orders_idempotency_idx ON fuel_checkout_orders(car_id, idempotency_key);
CREATE UNIQUE INDEX fuel_checkout_orders_external_idx ON fuel_checkout_orders(provider, external_order_id)
    WHERE external_order_id <> '';

-- +goose Down
UPDATE fuel_checkout_orders
SET external_order_id = 'pending-reservation:' || id
WHERE external_order_id = '';
DROP INDEX fuel_checkout_orders_external_idx;
ALTER TABLE fuel_checkout_orders ADD UNIQUE (provider, external_order_id);
DROP INDEX fuel_checkout_orders_idempotency_idx;
CREATE INDEX fuel_checkout_orders_idempotency_idx ON fuel_checkout_orders(car_id, idempotency_key);
