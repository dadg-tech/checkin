-- +goose Up
ALTER TABLE users ADD COLUMN city_code TEXT;
ALTER TABLE users ADD COLUMN notify_weather INTEGER NOT NULL DEFAULT 0 CHECK (notify_weather IN (0, 1));

CREATE TABLE weather_trigger_deliveries (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('cold_tires_5c', 'frost_battery_15c')),
    season_key TEXT NOT NULL,
    sent_at TEXT NOT NULL,
    snoozed_on TEXT,
    PRIMARY KEY (user_id, car_id, trigger_kind, season_key)
);
CREATE INDEX weather_deliveries_car ON weather_trigger_deliveries(car_id);

-- +goose Down
DROP TABLE weather_trigger_deliveries;
ALTER TABLE users DROP COLUMN notify_weather;
ALTER TABLE users DROP COLUMN city_code;
