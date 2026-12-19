-- +goose Up
-- Once a guest subscribes the paid garage may hold more than one car.
-- Leaving the channel must not reactivate write access via an old invite.
ALTER TABLE users ADD COLUMN has_joined_channel INTEGER NOT NULL DEFAULT 0
    CHECK (has_joined_channel IN (0, 1));
UPDATE users SET has_joined_channel = 1 WHERE channel_member = 1;

-- /invite is available only to the owner and current subscribers.
UPDATE telegram_chat_state SET menu_configured_at = NULL;

-- +goose StatementBegin
CREATE TRIGGER subscription_menu_update AFTER UPDATE OF channel_member, whitelisted ON users
WHEN NEW.channel_member <> OLD.channel_member OR NEW.whitelisted <> OLD.whitelisted
BEGIN
    UPDATE telegram_chat_state SET menu_configured_at = NULL WHERE chat_id = NEW.telegram_id;
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER subscription_menu_update;
ALTER TABLE users DROP COLUMN has_joined_channel;
