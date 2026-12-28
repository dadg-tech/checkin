-- +goose Up
CREATE TABLE car_transfer_offers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    seller_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash BLOB NOT NULL UNIQUE CHECK (length(token_hash) = 32),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'accepted', 'revoked', 'expired')),
    include_service_history INTEGER NOT NULL DEFAULT 1 CHECK (include_service_history IN (0, 1)),
    include_maintenance_plan INTEGER NOT NULL DEFAULT 0 CHECK (include_maintenance_plan IN (0, 1)),
    include_parts INTEGER NOT NULL DEFAULT 0 CHECK (include_parts IN (0, 1)),
    include_warranties INTEGER NOT NULL DEFAULT 0 CHECK (include_warranties IN (0, 1)),
    include_amounts INTEGER NOT NULL DEFAULT 0 CHECK (include_amounts IN (0, 1)),
    include_notes INTEGER NOT NULL DEFAULT 0 CHECK (include_notes IN (0, 1)),
    buyer_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    accepted_car_id INTEGER REFERENCES cars(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    accepted_at TEXT,
    revoked_at TEXT
);
CREATE INDEX car_transfer_offers_car_status_idx ON car_transfer_offers(car_id, status);
CREATE INDEX car_transfer_offers_seller_status_idx ON car_transfer_offers(seller_user_id, status);

-- +goose Down
DROP INDEX car_transfer_offers_seller_status_idx;
DROP INDEX car_transfer_offers_car_status_idx;
DROP TABLE car_transfer_offers;
