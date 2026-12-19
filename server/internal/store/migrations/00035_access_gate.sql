-- +goose Up
ALTER TABLE users ADD COLUMN channel_member INTEGER NOT NULL DEFAULT 0 CHECK (channel_member IN (0, 1));
ALTER TABLE users ADD COLUMN channel_checked_at TEXT;
ALTER TABLE users ADD COLUMN whitelisted INTEGER NOT NULL DEFAULT 0 CHECK (whitelisted IN (0, 1));
ALTER TABLE users ADD COLUMN whitelist_note TEXT NOT NULL DEFAULT '';

-- Existing beta accounts keep write access. New accounts do not.
UPDATE users SET whitelisted = 1 WHERE telegram_id IS NOT NULL;

ALTER TABLE users DROP COLUMN plan;
ALTER TABLE users DROP COLUMN car_limit;

-- +goose Down
ALTER TABLE users ADD COLUMN plan TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro'));
ALTER TABLE users ADD COLUMN car_limit INTEGER NOT NULL DEFAULT 1 CHECK (car_limit >= 1);
UPDATE users SET plan = 'pro', car_limit = 5 WHERE whitelisted = 1;
UPDATE users SET plan = 'free', car_limit = 1 WHERE whitelisted = 0;
ALTER TABLE users DROP COLUMN channel_member;
ALTER TABLE users DROP COLUMN channel_checked_at;
ALTER TABLE users DROP COLUMN whitelisted;
ALTER TABLE users DROP COLUMN whitelist_note;
