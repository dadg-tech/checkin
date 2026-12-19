-- +goose Up
ALTER TABLE maintenance_items
    ADD COLUMN expected_amount_kopecks INTEGER CHECK (expected_amount_kopecks BETWEEN 0 AND 10000000000);

CREATE INDEX service_logs_maintenance_latest_idx
    ON service_logs(maintenance_item_id, done_date DESC, id DESC)
    WHERE maintenance_item_id IS NOT NULL;

-- +goose Down
DROP INDEX service_logs_maintenance_latest_idx;
ALTER TABLE maintenance_items DROP COLUMN expected_amount_kopecks;
