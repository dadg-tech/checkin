-- +goose Up
CREATE TABLE mcp_action_receipts (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    request_key TEXT NOT NULL,
    request_digest BLOB NOT NULL,
    result_id INTEGER NOT NULL,
    PRIMARY KEY (car_id, request_key)
) WITHOUT ROWID;

-- +goose Down
DROP TABLE mcp_action_receipts;
