-- +goose Up
-- NULL keeps legacy matching, zero opts out, and a positive ID selects a trip.
ALTER TABLE expenses ADD COLUMN trip_id INTEGER CHECK (trip_id >= 0);
CREATE INDEX expenses_trip_idx ON expenses(car_id, trip_id) WHERE trip_id IS NOT NULL;

-- +goose Down
DROP INDEX expenses_trip_idx;
ALTER TABLE expenses DROP COLUMN trip_id;
