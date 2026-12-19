-- +goose Up
ALTER TABLE attachments ADD COLUMN deleted_at TEXT;
ALTER TABLE attachments ADD COLUMN deleted_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX attachments_car_active_idx ON attachments(car_id, id) WHERE deleted_at IS NULL;

CREATE TABLE mcp_attachment_uploads (
    digest BLOB PRIMARY KEY,
    token_id INTEGER NOT NULL REFERENCES mcp_tokens(id) ON DELETE CASCADE,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    request_key TEXT NOT NULL,
    request_hash BLOB NOT NULL,
    original_name TEXT NOT NULL,
    declared_content_type TEXT NOT NULL,
    declared_size_bytes INTEGER NOT NULL CHECK (declared_size_bytes > 0 AND declared_size_bytes <= 10485760),
    file_hash BLOB NOT NULL,
    uploaded_path TEXT,
    uploaded_content_type TEXT,
    uploaded_size_bytes INTEGER,
    uploaded_at INTEGER,
    expires_at INTEGER NOT NULL,
    UNIQUE (token_id, car_id, request_key)
) WITHOUT ROWID;
CREATE INDEX mcp_attachment_uploads_expiry_idx ON mcp_attachment_uploads(expires_at);

CREATE TABLE mcp_attachment_previews (
    digest BLOB PRIMARY KEY,
    token_id INTEGER NOT NULL REFERENCES mcp_tokens(id) ON DELETE CASCADE,
    car_id INTEGER NOT NULL,
    attachment_id INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    FOREIGN KEY (car_id, attachment_id) REFERENCES attachments(car_id, id) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE INDEX mcp_attachment_previews_expiry_idx ON mcp_attachment_previews(expires_at);

-- +goose StatementBegin
CREATE TRIGGER discard_staged_attachment AFTER DELETE ON mcp_attachment_uploads
WHEN OLD.uploaded_path IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM attachments WHERE file_path = OLD.uploaded_path
)
BEGIN
    INSERT OR IGNORE INTO account_deletion_files(path) VALUES (OLD.uploaded_path);
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER discard_staged_attachment;
DROP TABLE mcp_attachment_previews;
DROP TABLE mcp_attachment_uploads;
DROP INDEX attachments_car_active_idx;
ALTER TABLE attachments DROP COLUMN deleted_by_user_id;
ALTER TABLE attachments DROP COLUMN deleted_at;
