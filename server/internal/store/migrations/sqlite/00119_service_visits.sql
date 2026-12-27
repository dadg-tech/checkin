-- +goose Up
ALTER TABLE work_orders ADD COLUMN visit_plan TEXT NOT NULL DEFAULT '';
ALTER TABLE agreed_estimates ADD COLUMN source TEXT NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE agreed_estimates DROP COLUMN source;
ALTER TABLE work_orders DROP COLUMN visit_plan;
