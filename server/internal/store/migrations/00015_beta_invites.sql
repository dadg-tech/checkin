-- +goose Up
CREATE TABLE beta_invites (
    code TEXT PRIMARY KEY NOT NULL,
    creator_id INTEGER NOT NULL REFERENCES users(id),
    request_key TEXT NOT NULL,
    redeemed_by INTEGER UNIQUE REFERENCES users(id),
    created_at TEXT NOT NULL,
    redeemed_at TEXT,
    UNIQUE (creator_id, request_key),
    CHECK ((redeemed_by IS NULL) = (redeemed_at IS NULL))
);

-- Refresh the command menu on the next private message.
UPDATE telegram_chat_state SET menu_configured_at = NULL;

-- +goose Down
UPDATE telegram_chat_state SET menu_configured_at = NULL;
DROP TABLE beta_invites;
