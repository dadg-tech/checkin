-- +goose Up
ALTER TABLE pilot_recipients ADD COLUMN accepting INTEGER NOT NULL DEFAULT 0 CHECK (accepting IN (0,1));
ALTER TABLE pilot_recipients ADD COLUMN last_command INTEGER NOT NULL DEFAULT 0;
ALTER TABLE pilot_recipients ADD COLUMN bot_id INTEGER NOT NULL DEFAULT 0;

-- +goose Down
ALTER TABLE pilot_recipients DROP COLUMN bot_id;
ALTER TABLE pilot_recipients DROP COLUMN last_command;
ALTER TABLE pilot_recipients DROP COLUMN accepting;
