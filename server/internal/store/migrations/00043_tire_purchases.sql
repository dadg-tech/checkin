-- +goose Up
ALTER TABLE tire_sets ADD COLUMN lifespan_km INTEGER CHECK (lifespan_km BETWEEN 1 AND 9999999);
ALTER TABLE tire_sets ADD COLUMN purchase_expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL
    CHECK (purchase_expense_id IS NULL OR (purchase_date IS NOT NULL AND lifespan_km IS NOT NULL));
CREATE UNIQUE INDEX tire_sets_purchase ON tire_sets(purchase_expense_id) WHERE purchase_expense_id IS NOT NULL;

-- A corrected amount follows the expense. A different purchase needs a new link.
-- +goose StatementBegin
CREATE TRIGGER tire_purchase_changed AFTER UPDATE OF entry_date, category, car_id ON expenses
WHEN NEW.entry_date <> OLD.entry_date OR NEW.car_id <> OLD.car_id OR NEW.category NOT IN ('service', 'other')
BEGIN
    UPDATE tire_sets SET purchase_expense_id = NULL
    WHERE car_id = OLD.car_id AND purchase_expense_id = OLD.id;
END;
-- +goose StatementEnd

-- Also clear the mileage estimate when ON DELETE SET NULL runs.
-- +goose StatementBegin
CREATE TRIGGER tire_purchase_removed AFTER UPDATE OF purchase_expense_id ON tire_sets
WHEN NEW.purchase_expense_id IS NULL AND NEW.lifespan_km IS NOT NULL
BEGIN
    UPDATE tire_sets SET lifespan_km = NULL WHERE car_id = NEW.car_id AND season = NEW.season;
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER tire_purchase_removed;
DROP TRIGGER tire_purchase_changed;
DROP INDEX tire_sets_purchase;
ALTER TABLE tire_sets DROP COLUMN purchase_expense_id;
ALTER TABLE tire_sets DROP COLUMN lifespan_km;
