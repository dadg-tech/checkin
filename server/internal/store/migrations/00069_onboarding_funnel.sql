-- +goose Up
ALTER TABLE users ADD COLUMN interface_tour_version TEXT NOT NULL DEFAULT '';

CREATE TABLE onboarding_events (
    event_key TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    step TEXT NOT NULL CHECK (step IN ('welcome', 'car_profile', 'aha_prompt', 'first_action', 'interface_tour')),
    outcome TEXT NOT NULL CHECK (outcome IN ('viewed', 'completed', 'skipped', 'abandoned', 'sts_scanned', 'action_selected', 'dismissed')),
    detail TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL CHECK (source IN ('web', 'telegram', 'mcp', 'automation', 'unknown')),
    occurred_at TEXT NOT NULL
) WITHOUT ROWID;
CREATE INDEX onboarding_events_time_idx ON onboarding_events(occurred_at, user_id, step, outcome);
CREATE INDEX onboarding_events_user_idx ON onboarding_events(user_id, step, outcome, occurred_at);

-- +goose Down
DROP INDEX onboarding_events_user_idx;
DROP INDEX onboarding_events_time_idx;
DROP TABLE onboarding_events;
ALTER TABLE users DROP COLUMN interface_tour_version;
