-- +goose Up
ALTER TABLE attachments ADD COLUMN created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE reminder_snoozes ADD COLUMN created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE scheduled_reminders ADD COLUMN created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;

-- +goose Down
ALTER TABLE scheduled_reminders DROP COLUMN created_by_user_id;
ALTER TABLE reminder_snoozes DROP COLUMN created_by_user_id;
ALTER TABLE attachments DROP COLUMN created_by_user_id;
