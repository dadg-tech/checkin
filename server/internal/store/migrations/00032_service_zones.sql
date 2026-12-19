-- +goose Up
ALTER TABLE service_logs ADD COLUMN service_zones TEXT NOT NULL DEFAULT '[]' CHECK (json_type(service_zones) = 'array');
ALTER TABLE expenses ADD COLUMN service_zones TEXT NOT NULL DEFAULT '[]' CHECK (json_type(service_zones) = 'array');
ALTER TABLE maintenance_items ADD COLUMN service_zones TEXT NOT NULL DEFAULT '[]' CHECK (json_type(service_zones) = 'array');
ALTER TABLE car_issues ADD COLUMN service_zones TEXT NOT NULL DEFAULT '[]' CHECK (json_type(service_zones) = 'array');
ALTER TABLE symptoms ADD COLUMN service_zones TEXT NOT NULL DEFAULT '[]' CHECK (json_type(service_zones) = 'array');

-- +goose Down
ALTER TABLE symptoms DROP COLUMN service_zones;
ALTER TABLE car_issues DROP COLUMN service_zones;
ALTER TABLE maintenance_items DROP COLUMN service_zones;
ALTER TABLE expenses DROP COLUMN service_zones;
ALTER TABLE service_logs DROP COLUMN service_zones;
