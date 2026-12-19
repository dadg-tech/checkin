-- +goose Up
CREATE TABLE attachments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    expense_id INTEGER REFERENCES expenses(id) ON DELETE CASCADE,
    service_log_id INTEGER REFERENCES service_logs(id) ON DELETE CASCADE,
    file_path TEXT NOT NULL UNIQUE,
    original_name TEXT NOT NULL DEFAULT '',
    content_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
    created_at TEXT NOT NULL,
    CHECK (
        (expense_id IS NOT NULL AND service_log_id IS NULL) OR
        (expense_id IS NULL AND service_log_id IS NOT NULL)
    )
);
CREATE INDEX attachments_expense_idx ON attachments(expense_id) WHERE expense_id IS NOT NULL;
CREATE INDEX attachments_service_log_idx ON attachments(service_log_id) WHERE service_log_id IS NOT NULL;

CREATE TABLE telegram_chat_state (
    chat_id INTEGER PRIMARY KEY,
    mode TEXT NOT NULL DEFAULT 'idle' CHECK (mode IN ('idle', 'clarify_expense', 'pending_photo')),
    draft_json TEXT NOT NULL DEFAULT '{}',
    pending_file_path TEXT,
    pending_file_name TEXT,
    pending_content_type TEXT,
    pending_size_bytes INTEGER,
    last_expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
    last_attachment_id INTEGER REFERENCES attachments(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL
);

-- +goose Down
DROP TABLE telegram_chat_state;
DROP TABLE attachments;
