-- +goose Up
CREATE TABLE expense_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
    category TEXT NOT NULL CHECK (category IN ('fuel', 'service', 'wash', 'parking', 'insurance', 'other')),
    amount_kopecks INTEGER CHECK (amount_kopecks > 0),
    liters_ml INTEGER CHECK (liters_ml > 0),
    comment TEXT NOT NULL DEFAULT '',
    use_count INTEGER NOT NULL DEFAULT 0 CHECK (use_count >= 0),
    last_used_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

ALTER TABLE telegram_chat_state RENAME TO telegram_chat_state_stage4;
CREATE TABLE telegram_chat_state (
    chat_id INTEGER PRIMARY KEY,
    mode TEXT NOT NULL DEFAULT 'idle' CHECK (mode IN ('idle', 'clarify_expense', 'pending_photo', 'confirm_template')),
    draft_json TEXT NOT NULL DEFAULT '{}',
    pending_file_path TEXT,
    pending_file_name TEXT,
    pending_content_type TEXT,
    pending_size_bytes INTEGER,
    last_expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
    last_attachment_id INTEGER REFERENCES attachments(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL
);
INSERT INTO telegram_chat_state (
    chat_id, mode, draft_json, pending_file_path, pending_file_name,
    pending_content_type, pending_size_bytes, last_expense_id, last_attachment_id, updated_at
)
SELECT
    chat_id, mode, draft_json, pending_file_path, pending_file_name,
    pending_content_type, pending_size_bytes, last_expense_id, last_attachment_id, updated_at
FROM telegram_chat_state_stage4;
DROP TABLE telegram_chat_state_stage4;

-- +goose Down
ALTER TABLE telegram_chat_state RENAME TO telegram_chat_state_stage5;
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
INSERT INTO telegram_chat_state (
    chat_id, mode, draft_json, pending_file_path, pending_file_name,
    pending_content_type, pending_size_bytes, last_expense_id, last_attachment_id, updated_at
)
SELECT
    chat_id,
    CASE WHEN mode = 'confirm_template' THEN 'idle' ELSE mode END,
    CASE WHEN mode = 'confirm_template' THEN '{}' ELSE draft_json END,
    pending_file_path, pending_file_name,
    pending_content_type, pending_size_bytes, last_expense_id, last_attachment_id, updated_at
FROM telegram_chat_state_stage5;
DROP TABLE telegram_chat_state_stage5;
DROP TABLE expense_templates;
