-- +goose Up
CREATE TABLE car_workshops (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    master_name TEXT NOT NULL DEFAULT '' CHECK (length(master_name) <= 80),
    phone TEXT NOT NULL DEFAULT '' CHECK (length(phone) <= 40),
    address TEXT NOT NULL DEFAULT '' CHECK (length(address) <= 200),
    notes TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 500),
    rating INTEGER CHECK (rating BETWEEN 1 AND 5),
    created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX car_workshops_name ON car_workshops(car_id, lower(name));
CREATE INDEX car_workshops_author ON car_workshops(created_by_user_id);

-- +goose Down
DROP TABLE car_workshops;
