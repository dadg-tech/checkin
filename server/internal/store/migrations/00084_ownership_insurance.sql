-- +goose Up
CREATE INDEX expenses_insurance_date_idx ON expenses(car_id, entry_date)
    WHERE category = 'insurance';

-- +goose Down
DROP INDEX expenses_insurance_date_idx;
