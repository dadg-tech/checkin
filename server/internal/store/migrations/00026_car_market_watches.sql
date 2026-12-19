-- +goose Up
CREATE TABLE car_market_watches (
    car_id INTEGER PRIMARY KEY REFERENCES cars(id) ON DELETE CASCADE,
    model_id TEXT NOT NULL,
    make TEXT NOT NULL,
    model_name TEXT NOT NULL,
    year INTEGER NOT NULL,
    months TEXT NOT NULL CHECK (json_valid(months) AND json_array_length(months) > 0),
    updated_at_ns INTEGER NOT NULL
);

-- +goose Down
DROP TABLE car_market_watches;
