-- +goose Up
CREATE TABLE fuel_checkout_orders (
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
CREATE INDEX fuel_checkout_orders_car_idx ON fuel_checkout_orders(car_id, id DESC);
CREATE INDEX fuel_checkout_orders_idempotency_idx ON fuel_checkout_orders(car_id, idempotency_key);

CREATE TABLE user_webhooks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    car_id INTEGER REFERENCES cars(id) ON DELETE CASCADE,
    url TEXT NOT NULL,
    secret_encrypted TEXT NOT NULL,
    events_json TEXT NOT NULL DEFAULT '[]',
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX user_webhooks_user_idx ON user_webhooks(user_id, id DESC);

CREATE TABLE webhook_deliveries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    webhook_id INTEGER NOT NULL REFERENCES user_webhooks(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    next_attempt_at TEXT,
    last_status_code INTEGER,
    last_error TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    delivered_at TEXT
);
CREATE INDEX webhook_deliveries_pending_idx ON webhook_deliveries(status, next_attempt_at, id);
CREATE INDEX webhook_deliveries_webhook_idx ON webhook_deliveries(webhook_id, id DESC);

-- +goose Down
DROP INDEX webhook_deliveries_webhook_idx;
DROP INDEX webhook_deliveries_pending_idx;
DROP TABLE webhook_deliveries;
DROP INDEX user_webhooks_user_idx;
DROP TABLE user_webhooks;
DROP INDEX fuel_checkout_orders_idempotency_idx;
DROP INDEX fuel_checkout_orders_car_idx;
DROP TABLE fuel_checkout_orders;
