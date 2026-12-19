-- +goose Up
CREATE TABLE installed_parts (
    car_id INTEGER NOT NULL,
    id TEXT NOT NULL,
    service_log_id INTEGER NOT NULL,
    zone TEXT NOT NULL CHECK (zone IN ('engine', 'transmission', 'front', 'rear', 'brakes', 'wheels', 'body', 'electrical')),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    name_key TEXT NOT NULL,
    sku TEXT NOT NULL CHECK (length(sku) BETWEEN 1 AND 80),
    amount_kopecks INTEGER CHECK (amount_kopecks BETWEEN 1 AND 10000000000),
    purchase_url TEXT NOT NULL DEFAULT '' CHECK (length(purchase_url) <= 2048),
    PRIMARY KEY (car_id, id),
    UNIQUE (car_id, service_log_id, zone, name_key),
    FOREIGN KEY (car_id, service_log_id) REFERENCES service_logs(car_id, id) ON DELETE CASCADE
);

-- +goose Down
DROP TABLE installed_parts;
