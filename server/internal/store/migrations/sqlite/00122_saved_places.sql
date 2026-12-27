-- +goose Up
CREATE TABLE saved_places (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    places_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, car_id)
);
CREATE INDEX saved_places_car_idx ON saved_places(car_id);

-- +goose Down
DROP TABLE saved_places;
