-- +goose Up
CREATE TABLE review_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL,
    estimate_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    order_key TEXT NOT NULL UNIQUE,
    price_id TEXT NOT NULL CHECK (length(price_id) > 0),
    link_id TEXT NOT NULL CHECK (length(link_id) > 0),
    generation INTEGER NOT NULL CHECK (generation > 0),
    payment_id TEXT UNIQUE,
    status TEXT NOT NULL CHECK (status IN ('creating', 'pending', 'needs_reconciliation', 'succeeded', 'canceled')),
    report_json TEXT,
    created_at TEXT NOT NULL,
    CHECK (status = 'creating' OR payment_id IS NOT NULL),
    CHECK (status = 'succeeded' OR report_json IS NULL),
    FOREIGN KEY (car_id, estimate_id) REFERENCES agreed_estimates(car_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX review_orders_active ON review_orders (car_id, estimate_id, user_id) WHERE status <> 'canceled';

-- +goose Down
DROP TABLE review_orders;
