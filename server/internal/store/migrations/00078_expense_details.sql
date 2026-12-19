-- +goose Up
-- Replace only the two constrained columns. Existing foreign keys continue to
-- refer to the same expenses, including payments referenced by work orders.
DROP TRIGGER tire_purchase_changed;
DROP TRIGGER work_order_prices_revoke_payment;
DROP TRIGGER bank_month_expense_update;
DROP INDEX expenses_fuel_date_idx;

ALTER TABLE expenses ADD COLUMN new_category TEXT NOT NULL DEFAULT 'other' CHECK (new_category IN ('fuel','service','wash','parking','insurance','tires','other'));
ALTER TABLE expenses ADD COLUMN new_source TEXT NOT NULL DEFAULT 'manual' CHECK (new_source IN ('manual','qr','photo','voice','sber','tbank','alfa','notice','bank'));
ALTER TABLE expenses ADD COLUMN tank_status TEXT NOT NULL DEFAULT 'full' CHECK (tank_status IN ('full','partial','unknown'));
ALTER TABLE expenses ADD COLUMN subcategory TEXT NOT NULL DEFAULT '';
ALTER TABLE expenses ADD COLUMN date_precision TEXT NOT NULL DEFAULT 'day' CHECK (date_precision IN ('day','month'));
ALTER TABLE expenses ADD COLUMN line_items TEXT NOT NULL DEFAULT '[]' CHECK (json_type(line_items) = 'array');
ALTER TABLE expenses ADD COLUMN refund_of_expense_id INTEGER REFERENCES expenses(id) ON DELETE NO ACTION;
ALTER TABLE expenses ADD COLUMN refund_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE expenses ADD COLUMN external_transaction_id TEXT;

UPDATE expenses SET new_category = category, new_source = source,
    is_full_tank = CASE WHEN category = 'fuel' THEN is_full_tank ELSE 1 END,
    tank_status = CASE WHEN category = 'fuel' AND is_full_tank = 0 THEN 'partial' ELSE 'full' END;
UPDATE expenses AS e SET new_source = b.bank, external_transaction_id = b.fingerprint
FROM bank_operations AS b
WHERE b.car_id = e.car_id AND b.expense_id = e.id AND b.created_expense = 1 AND e.source = 'manual';
UPDATE expenses SET new_category = 'tires', subcategory = 'tire_set'
WHERE category = 'other' AND EXISTS (
    SELECT 1 FROM tire_sets t WHERE t.car_id = expenses.car_id AND t.purchase_expense_id = expenses.id
);
ALTER TABLE expenses DROP COLUMN category;
ALTER TABLE expenses RENAME COLUMN new_category TO category;
ALTER TABLE expenses DROP COLUMN source;
ALTER TABLE expenses RENAME COLUMN new_source TO source;
CREATE INDEX expenses_fuel_date_idx ON expenses(car_id, entry_date, id) WHERE category = 'fuel';

CREATE UNIQUE INDEX expenses_external_idx ON expenses(car_id, source, external_transaction_id)
    WHERE external_transaction_id IS NOT NULL AND external_transaction_id <> '';
CREATE INDEX expenses_refund_idx ON expenses(car_id, refund_of_expense_id) WHERE refund_of_expense_id IS NOT NULL;

CREATE TABLE expense_links (
    car_id INTEGER NOT NULL,
    expense_id INTEGER NOT NULL,
    link_type TEXT NOT NULL CHECK (length(trim(link_type)) BETWEEN 1 AND 40),
    target_type TEXT NOT NULL CHECK (target_type IN (
        'expense', 'service_log', 'work_order', 'attachment', 'part', 'line_item',
        'document', 'supply', 'inspection', 'symptom', 'tire_set', 'external'
    )),
    target_id INTEGER NOT NULL DEFAULT 0,
    target_key TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    CHECK (CASE WHEN target_type IN ('part', 'tire_set') THEN target_key <> '' AND target_id = 0 ELSE target_id > 0 AND target_key = '' END),
    PRIMARY KEY (car_id, expense_id, link_type, target_type, target_id, target_key),
    FOREIGN KEY (car_id, expense_id) REFERENCES expenses(car_id, id) ON DELETE CASCADE
);
CREATE INDEX expense_links_target_idx ON expense_links(car_id, target_type, target_id);

-- +goose StatementBegin
CREATE TRIGGER expense_links_delete_expenses AFTER DELETE ON expenses
BEGIN
    DELETE FROM expense_links WHERE car_id=OLD.car_id AND target_type IN ('expense') AND target_id=OLD.id;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER expense_links_delete_service_logs AFTER DELETE ON service_logs
BEGIN
    DELETE FROM expense_links WHERE car_id=OLD.car_id AND target_type IN ('service_log','document') AND target_id=OLD.id;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER expense_links_delete_work_orders AFTER DELETE ON work_orders
BEGIN
    DELETE FROM expense_links WHERE car_id=OLD.car_id AND target_type IN ('work_order') AND target_id=OLD.expense_id;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER expense_links_delete_supplies AFTER DELETE ON supplies
BEGIN
    DELETE FROM expense_links WHERE car_id=OLD.car_id AND target_type IN ('supply') AND target_id=OLD.id;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER expense_links_delete_inspections AFTER DELETE ON inspections
BEGIN
    DELETE FROM expense_links WHERE car_id=OLD.car_id AND target_type IN ('inspection') AND target_id=OLD.id;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER expense_links_delete_symptoms AFTER DELETE ON symptoms
BEGIN
    DELETE FROM expense_links WHERE car_id=OLD.car_id AND target_type IN ('symptom') AND target_id=OLD.id;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER expense_links_delete_attachments AFTER DELETE ON attachments
BEGIN
    DELETE FROM expense_links WHERE car_id=OLD.car_id AND target_type IN ('attachment') AND target_id=OLD.id;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER expense_links_delete_installed_parts AFTER DELETE ON installed_parts
BEGIN
    DELETE FROM expense_links WHERE car_id=OLD.car_id AND target_type IN ('part') AND target_key=OLD.id;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER expense_links_delete_tire_sets AFTER DELETE ON tire_sets
BEGIN
    DELETE FROM expense_links WHERE car_id=OLD.car_id AND target_type IN ('tire_set') AND target_key=OLD.season;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER tire_purchase_changed AFTER UPDATE OF entry_date, category, car_id ON expenses
WHEN NEW.entry_date <> OLD.entry_date OR NEW.car_id <> OLD.car_id OR NEW.category NOT IN ('service', 'other', 'tires')
BEGIN
    UPDATE tire_sets SET purchase_expense_id = NULL
    WHERE car_id = OLD.car_id AND purchase_expense_id = OLD.id;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER work_order_prices_revoke_payment AFTER UPDATE OF amount_kopecks, entry_date, category ON expenses
WHEN OLD.amount_kopecks <> NEW.amount_kopecks OR OLD.entry_date <> NEW.entry_date OR OLD.category <> NEW.category
BEGIN
    UPDATE work_order_prices SET shared_car_id = NULL
    WHERE car_id = NEW.car_id AND service_log_id IN (
        SELECT service_log_id FROM service_log_payments WHERE car_id = NEW.car_id AND expense_id = NEW.id
    );
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER bank_month_expense_update AFTER UPDATE ON expenses
BEGIN
    INSERT INTO bank_months(car_id, month, revision)
    SELECT OLD.car_id, substr(OLD.entry_date, 1, 7), 1
    UNION SELECT NEW.car_id, substr(NEW.entry_date, 1, 7), 1
    ON CONFLICT(car_id, month) DO UPDATE SET revision = revision + 1, batch_id = NULL;
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER bank_month_expense_update;
UPDATE expenses AS e SET source = 'manual', external_transaction_id = NULL
FROM bank_operations AS b
WHERE b.car_id = e.car_id AND b.expense_id = e.id AND b.created_expense = 1
    AND e.source = b.bank AND e.external_transaction_id = b.fingerprint;
CREATE TEMP TABLE expense_downgrade_guard (ok INTEGER CHECK (ok = 1));
INSERT INTO expense_downgrade_guard SELECT NOT EXISTS (
    SELECT 1 FROM expenses WHERE source NOT IN ('manual','qr','photo','voice') OR
    tank_status='unknown' OR date_precision='month' OR line_items<>'[]' OR refund_of_expense_id IS NOT NULL
    OR external_transaction_id IS NOT NULL OR subcategory NOT IN ('','tire_set')
    UNION ALL SELECT 1 FROM expense_links
);
DROP TABLE expense_downgrade_guard;
DROP TRIGGER tire_purchase_changed;
DROP TRIGGER work_order_prices_revoke_payment;
DROP INDEX expenses_fuel_date_idx;
DROP TRIGGER expense_links_delete_expenses;
DROP TRIGGER expense_links_delete_service_logs;
DROP TRIGGER expense_links_delete_work_orders;
DROP TRIGGER expense_links_delete_supplies;
DROP TRIGGER expense_links_delete_inspections;
DROP TRIGGER expense_links_delete_symptoms;
DROP TRIGGER expense_links_delete_attachments;
DROP TRIGGER expense_links_delete_installed_parts;
DROP TRIGGER expense_links_delete_tire_sets;
DROP TABLE expense_links;
DROP INDEX expenses_external_idx;
DROP INDEX expenses_refund_idx;
ALTER TABLE expenses ADD COLUMN new_category TEXT NOT NULL DEFAULT 'other' CHECK (new_category IN ('fuel','service','wash','parking','insurance','other'));
ALTER TABLE expenses ADD COLUMN new_source TEXT NOT NULL DEFAULT 'manual' CHECK (new_source IN ('manual','qr','photo','voice'));
UPDATE expenses SET new_category = CASE WHEN category = 'tires' THEN 'other' ELSE category END, new_source = source;
ALTER TABLE expenses DROP COLUMN category;
ALTER TABLE expenses RENAME COLUMN new_category TO category;
ALTER TABLE expenses DROP COLUMN source;
ALTER TABLE expenses RENAME COLUMN new_source TO source;
CREATE INDEX expenses_fuel_date_idx ON expenses(car_id, entry_date, id) WHERE category = 'fuel';
ALTER TABLE expenses DROP COLUMN tank_status;
ALTER TABLE expenses DROP COLUMN subcategory;
ALTER TABLE expenses DROP COLUMN date_precision;
ALTER TABLE expenses DROP COLUMN line_items;
ALTER TABLE expenses DROP COLUMN refund_of_expense_id;
ALTER TABLE expenses DROP COLUMN refund_reason;
ALTER TABLE expenses DROP COLUMN external_transaction_id;

-- +goose StatementBegin
CREATE TRIGGER tire_purchase_changed AFTER UPDATE OF entry_date, category, car_id ON expenses
WHEN NEW.entry_date <> OLD.entry_date OR NEW.car_id <> OLD.car_id OR NEW.category NOT IN ('service', 'other')
BEGIN
    UPDATE tire_sets SET purchase_expense_id = NULL
    WHERE car_id = OLD.car_id AND purchase_expense_id = OLD.id;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER work_order_prices_revoke_payment AFTER UPDATE OF amount_kopecks, entry_date, category ON expenses
WHEN OLD.amount_kopecks <> NEW.amount_kopecks OR OLD.entry_date <> NEW.entry_date OR OLD.category <> NEW.category
BEGIN
    UPDATE work_order_prices SET shared_car_id = NULL
    WHERE car_id = NEW.car_id AND service_log_id IN (
        SELECT service_log_id FROM service_log_payments WHERE car_id = NEW.car_id AND expense_id = NEW.id
    );
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER bank_month_expense_update AFTER UPDATE ON expenses
BEGIN
    INSERT INTO bank_months(car_id, month, revision)
    SELECT OLD.car_id, substr(OLD.entry_date, 1, 7), 1
    UNION SELECT NEW.car_id, substr(NEW.entry_date, 1, 7), 1
    ON CONFLICT(car_id, month) DO UPDATE SET revision = revision + 1, batch_id = NULL;
END;
-- +goose StatementEnd
