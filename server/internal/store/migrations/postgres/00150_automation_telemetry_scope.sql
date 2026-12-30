-- +goose Up
ALTER TABLE automation_tokens DROP CONSTRAINT automation_tokens_scope_check;
ALTER TABLE automation_tokens ADD CONSTRAINT automation_tokens_scope_check
    CHECK (scope IN ('fuel', 'odometer', 'watch', 'notice', 'widget', 'telemetry'));

-- +goose Down
DELETE FROM automation_tokens WHERE scope = 'telemetry';
ALTER TABLE automation_tokens DROP CONSTRAINT automation_tokens_scope_check;
ALTER TABLE automation_tokens ADD CONSTRAINT automation_tokens_scope_check
    CHECK (scope IN ('fuel', 'odometer', 'watch', 'notice', 'widget'));
