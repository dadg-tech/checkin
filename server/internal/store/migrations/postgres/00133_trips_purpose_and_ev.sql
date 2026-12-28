-- +goose Up
ALTER TABLE trips ADD COLUMN purpose TEXT NOT NULL DEFAULT 'personal' CHECK (purpose IN ('personal', 'business'));
ALTER TABLE trips ADD COLUMN source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'auto'));
ALTER TABLE cars ADD COLUMN powertrain TEXT NOT NULL DEFAULT 'ice' CHECK (powertrain IN ('ice', 'hybrid', 'phev', 'ev'));
ALTER TABLE cars ADD COLUMN battery_capacity_kwh DOUBLE PRECISION CHECK (battery_capacity_kwh IS NULL OR (battery_capacity_kwh > 0 AND battery_capacity_kwh <= 500));
ALTER TABLE expenses ADD COLUMN energy_wh BIGINT CHECK (energy_wh IS NULL OR energy_wh >= 0);
ALTER TABLE expenses ADD COLUMN charging_type TEXT CHECK (charging_type IS NULL OR charging_type IN ('home_day', 'home_night', 'dc_fast', 'ac_public'));
ALTER TABLE expenses ADD COLUMN battery_soh_pct DOUBLE PRECISION CHECK (battery_soh_pct IS NULL OR (battery_soh_pct >= 0 AND battery_soh_pct <= 100));

-- +goose Down
ALTER TABLE expenses DROP COLUMN battery_soh_pct;
ALTER TABLE expenses DROP COLUMN charging_type;
ALTER TABLE expenses DROP COLUMN energy_wh;
ALTER TABLE cars DROP COLUMN battery_capacity_kwh;
ALTER TABLE cars DROP COLUMN powertrain;
ALTER TABLE trips DROP COLUMN source;
ALTER TABLE trips DROP COLUMN purpose;
