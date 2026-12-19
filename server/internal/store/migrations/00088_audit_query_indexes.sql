-- +goose Up
CREATE INDEX IF NOT EXISTS reminder_deliveries_car_id_desc_idx ON reminder_deliveries(car_id, id DESC);
CREATE INDEX IF NOT EXISTS telegram_intake_batches_car_expense_confirmed_idx
    ON telegram_intake_batches(car_id, expense_id) WHERE confirmed_visit = 1;

-- Look up candidate pairs without scanning the rest of the same day's expenses.
CREATE INDEX expenses_import_date_amount_idx ON expenses(car_id, entry_date, amount_kopecks);

-- Index only legacy identifiers that differ from Go strings.TrimSpace.
CREATE INDEX expenses_legacy_external_idx ON expenses(car_id, source,
    trim(external_transaction_id, char(9,10,11,12,13,32,133,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288)))
    WHERE external_transaction_id <>
    trim(external_transaction_id, char(9,10,11,12,13,32,133,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288));

-- +goose Down
DROP INDEX expenses_legacy_external_idx;
DROP INDEX expenses_import_date_amount_idx;
DROP INDEX IF EXISTS telegram_intake_batches_car_expense_confirmed_idx;
DROP INDEX IF EXISTS reminder_deliveries_car_id_desc_idx;
