-- +goose Up
CREATE TABLE telegram_processed_messages (
    chat_id INTEGER NOT NULL,
    message_id INTEGER NOT NULL,
    PRIMARY KEY (chat_id, message_id)
) WITHOUT ROWID;

-- +goose Down
DROP TABLE telegram_processed_messages;
