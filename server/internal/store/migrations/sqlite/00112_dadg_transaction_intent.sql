-- +goose Up
ALTER TABLE dadg_oidc_transactions ADD COLUMN intent TEXT NOT NULL DEFAULT 'login';
ALTER TABLE dadg_oidc_transactions ADD COLUMN link_user_id INTEGER NOT NULL DEFAULT 0;
ALTER TABLE dadg_oidc_transactions ADD COLUMN return_to TEXT NOT NULL DEFAULT '/';
-- +goose Down
ALTER TABLE dadg_oidc_transactions DROP COLUMN return_to;
ALTER TABLE dadg_oidc_transactions DROP COLUMN link_user_id;
ALTER TABLE dadg_oidc_transactions DROP COLUMN intent;
