-- +goose Up
ALTER TABLE ai_call_metrics ADD COLUMN confirmation_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE ai_call_metrics ADD COLUMN confirmation_car_id INTEGER REFERENCES cars(id) ON DELETE SET NULL;

-- +goose Down
ALTER TABLE ai_call_metrics DROP COLUMN confirmation_car_id;
ALTER TABLE ai_call_metrics DROP COLUMN confirmation_user_id;
