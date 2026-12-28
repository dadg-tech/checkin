-- +goose Up
CREATE TABLE workshop_handoffs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    workshop_name TEXT NOT NULL CHECK (workshop_name <> ''),
    consent_scope_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'estimated', 'approved', 'invoiced', 'confirmed', 'revoked')),
    estimate_lines_json TEXT NOT NULL DEFAULT '[]',
    approved_lines_json TEXT NOT NULL DEFAULT '[]',
    invoice_lines_json TEXT NOT NULL DEFAULT '[]',
    invoice_ref TEXT NOT NULL DEFAULT '',
    service_log_id INTEGER REFERENCES service_logs(id) ON DELETE SET NULL,
    expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
    idempotency_key TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX workshop_handoffs_order_idx
    ON workshop_handoffs(car_id, workshop_name, invoice_ref)
    WHERE invoice_ref <> '';
CREATE UNIQUE INDEX workshop_handoffs_idempotency_idx
    ON workshop_handoffs(car_id, idempotency_key)
    WHERE idempotency_key <> '';

-- +goose Down
DROP INDEX workshop_handoffs_idempotency_idx;
DROP INDEX workshop_handoffs_order_idx;
DROP TABLE workshop_handoffs;
