-- +goose Up
CREATE TABLE mcp_imports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    actor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('preview', 'committed', 'rolled_back')),
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    committed_at TEXT,
    rolled_back_at TEXT,
    request_digest BLOB NOT NULL,
    total INTEGER NOT NULL,
    ready INTEGER NOT NULL,
    possible INTEGER NOT NULL,
    duplicates INTEGER NOT NULL,
    invalid INTEGER NOT NULL,
    ready_kopecks INTEGER NOT NULL,
    possible_kopecks INTEGER NOT NULL,
    total_kopecks INTEGER NOT NULL,
    created_count INTEGER NOT NULL DEFAULT 0,
    skipped_count INTEGER NOT NULL DEFAULT 0,
    duplicate_count INTEGER NOT NULL DEFAULT 0,
    error_count INTEGER NOT NULL DEFAULT 0,
    created_kopecks INTEGER NOT NULL DEFAULT 0,
    UNIQUE (car_id, id)
);
CREATE INDEX mcp_imports_actor_idx ON mcp_imports(car_id, actor_id, id DESC);

CREATE TABLE mcp_import_rows (
    car_id INTEGER NOT NULL,
    import_id INTEGER NOT NULL,
    row_number INTEGER NOT NULL CHECK (row_number > 0),
    preview_status TEXT NOT NULL CHECK (preview_status IN ('ready', 'possible', 'duplicate', 'invalid')),
    commit_status TEXT CHECK (commit_status IS NULL OR commit_status IN ('created', 'skipped', 'duplicate', 'error', 'rolled_back')),
    match_row INTEGER NOT NULL DEFAULT 0,
    match_expense_id INTEGER NOT NULL DEFAULT 0,
    match_reason TEXT NOT NULL DEFAULT '',
    error_field TEXT NOT NULL DEFAULT '',
    error_message TEXT NOT NULL DEFAULT '',
    expense BLOB NOT NULL,
    expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
    PRIMARY KEY (import_id, row_number),
    FOREIGN KEY (car_id, import_id) REFERENCES mcp_imports(car_id, id) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE INDEX mcp_import_rows_expense_idx ON mcp_import_rows(car_id, import_id, expense_id);

-- +goose Down
DROP TABLE mcp_import_rows;
DROP TABLE mcp_imports;
