-- +goose Up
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

CREATE TABLE fuel_checkout_orders_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    external_order_id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'authorized', 'dispensing', 'completed', 'partial', 'cancelled', 'failed')),
    authorized_minor INTEGER NOT NULL DEFAULT 0 CHECK (authorized_minor >= 0),
    settled_minor INTEGER NOT NULL DEFAULT 0 CHECK (settled_minor >= 0),
    volume_ml INTEGER NOT NULL DEFAULT 0 CHECK (volume_ml >= 0),
    fuel_grade TEXT NOT NULL DEFAULT '',
    station_name TEXT NOT NULL DEFAULT '',
    ofd_fiscal_key TEXT NOT NULL DEFAULT '',
    linked_expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
INSERT INTO fuel_checkout_orders_new (
    id, car_id, user_id, provider, external_order_id, idempotency_key, status, authorized_minor,
    settled_minor, volume_ml, fuel_grade, station_name, ofd_fiscal_key, linked_expense_id, created_at, updated_at
)
SELECT id, car_id, user_id, provider,
    CASE WHEN external_order_id = 'pending-reservation:' || id THEN '' ELSE external_order_id END,
    idempotency_key, status, authorized_minor,
    settled_minor, volume_ml, fuel_grade, station_name, ofd_fiscal_key, linked_expense_id, created_at, updated_at
FROM fuel_checkout_orders;

-- Keep the ID high-water mark even if the highest order was removed.
DELETE FROM sqlite_sequence WHERE name = 'fuel_checkout_orders_new';
INSERT INTO sqlite_sequence (name, seq)
SELECT 'fuel_checkout_orders_new', seq FROM sqlite_sequence WHERE name = 'fuel_checkout_orders';

DROP TABLE fuel_checkout_orders;
ALTER TABLE fuel_checkout_orders_new RENAME TO fuel_checkout_orders;
CREATE INDEX fuel_checkout_orders_car_idx ON fuel_checkout_orders(car_id, id DESC);
CREATE UNIQUE INDEX fuel_checkout_orders_idempotency_idx ON fuel_checkout_orders(car_id, idempotency_key);
CREATE UNIQUE INDEX fuel_checkout_orders_external_idx ON fuel_checkout_orders(provider, external_order_id)
    WHERE external_order_id <> '';

-- +goose Down
CREATE TABLE fuel_checkout_orders_old (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    external_order_id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'authorized', 'dispensing', 'completed', 'partial', 'cancelled', 'failed')),
    authorized_minor INTEGER NOT NULL DEFAULT 0 CHECK (authorized_minor >= 0),
    settled_minor INTEGER NOT NULL DEFAULT 0 CHECK (settled_minor >= 0),
    volume_ml INTEGER NOT NULL DEFAULT 0 CHECK (volume_ml >= 0),
    fuel_grade TEXT NOT NULL DEFAULT '',
    station_name TEXT NOT NULL DEFAULT '',
    ofd_fiscal_key TEXT NOT NULL DEFAULT '',
    linked_expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (provider, external_order_id)
);
INSERT INTO fuel_checkout_orders_old (
    id, car_id, user_id, provider, external_order_id, idempotency_key, status, authorized_minor,
    settled_minor, volume_ml, fuel_grade, station_name, ofd_fiscal_key, linked_expense_id, created_at, updated_at
)
SELECT id, car_id, user_id, provider,
    CASE WHEN external_order_id = '' THEN 'pending-reservation:' || id ELSE external_order_id END,
    idempotency_key, status, authorized_minor,
    settled_minor, volume_ml, fuel_grade, station_name, ofd_fiscal_key, linked_expense_id, created_at, updated_at
FROM fuel_checkout_orders;

-- Keep the ID high-water mark even if the highest order was removed.
DELETE FROM sqlite_sequence WHERE name = 'fuel_checkout_orders_old';
INSERT INTO sqlite_sequence (name, seq)
SELECT 'fuel_checkout_orders_old', seq FROM sqlite_sequence WHERE name = 'fuel_checkout_orders';

DROP TABLE fuel_checkout_orders;
ALTER TABLE fuel_checkout_orders_old RENAME TO fuel_checkout_orders;
CREATE INDEX fuel_checkout_orders_car_idx ON fuel_checkout_orders(car_id, id DESC);
CREATE INDEX fuel_checkout_orders_idempotency_idx ON fuel_checkout_orders(car_id, idempotency_key);
