-- +goose Up
CREATE TABLE supplies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    location TEXT NOT NULL CHECK (location IN ('garage', 'trunk')),
    unit TEXT NOT NULL CHECK (unit IN ('pcs', 'ml')),
    quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 9999999),
    purchase_date TEXT NOT NULL,
    expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
    idempotency_key TEXT NOT NULL,
    UNIQUE (car_id, id),
    UNIQUE (car_id, expense_id),
    UNIQUE (car_id, idempotency_key),
    FOREIGN KEY (car_id, expense_id) REFERENCES expenses(car_id, id)
);

CREATE TABLE supply_uses (
    id INTEGER PRIMARY KEY,
    car_id INTEGER NOT NULL,
    service_log_id INTEGER NOT NULL,
    supply_id INTEGER NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 9999999),
    UNIQUE (car_id, service_log_id, supply_id),
    FOREIGN KEY (car_id, service_log_id) REFERENCES service_logs(car_id, id) ON DELETE CASCADE,
    FOREIGN KEY (car_id, supply_id) REFERENCES supplies(car_id, id) ON DELETE CASCADE
);
CREATE INDEX supply_uses_supply_idx ON supply_uses(car_id, supply_id);

CREATE VIEW supply_balances AS
SELECT s.*, s.quantity - COALESCE((
    SELECT SUM(u.quantity) FROM supply_uses u WHERE u.car_id = s.car_id AND u.supply_id = s.id
), 0) AS remaining
FROM supplies s;

-- +goose Down
DROP VIEW supply_balances;
DROP TABLE supply_uses;
DROP TABLE supplies;
