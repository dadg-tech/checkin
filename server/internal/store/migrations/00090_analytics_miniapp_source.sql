-- +goose Up
-- Mini App sessions are their own channel. Older rows stay web: the previous
-- writer folded miniapp into web, and the event key does not record the client.
CREATE TABLE product_analytics_events_v90 (
    event_key TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('activity', 'useful')),
    source TEXT NOT NULL CHECK (source IN ('web', 'miniapp', 'telegram', 'mcp', 'automation', 'unknown')),
    occurred_at TEXT NOT NULL
) WITHOUT ROWID;
INSERT INTO product_analytics_events_v90 (event_key, user_id, kind, source, occurred_at)
SELECT event_key, user_id, kind, source, occurred_at FROM product_analytics_events;
DROP TABLE product_analytics_events;
ALTER TABLE product_analytics_events_v90 RENAME TO product_analytics_events;
CREATE INDEX product_analytics_time_idx ON product_analytics_events(occurred_at, user_id, source, kind);
CREATE INDEX product_analytics_user_idx ON product_analytics_events(user_id, source, occurred_at, kind);

CREATE TABLE onboarding_events_v90 (
    event_key TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    step TEXT NOT NULL CHECK (step IN ('welcome', 'car_profile', 'aha_prompt', 'first_action', 'interface_tour')),
    outcome TEXT NOT NULL CHECK (outcome IN ('viewed', 'completed', 'skipped', 'abandoned', 'sts_scanned', 'action_selected', 'dismissed')),
    detail TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL CHECK (source IN ('web', 'miniapp', 'telegram', 'mcp', 'automation', 'unknown')),
    occurred_at TEXT NOT NULL
) WITHOUT ROWID;
INSERT INTO onboarding_events_v90 (event_key, user_id, step, outcome, detail, source, occurred_at)
SELECT event_key, user_id, step, outcome, detail, source, occurred_at FROM onboarding_events;
DROP TABLE onboarding_events;
ALTER TABLE onboarding_events_v90 RENAME TO onboarding_events;
CREATE INDEX onboarding_events_time_idx ON onboarding_events(occurred_at, user_id, step, outcome);
CREATE INDEX onboarding_events_user_idx ON onboarding_events(user_id, step, outcome, occurred_at);

-- +goose Down
UPDATE product_analytics_events SET source = 'web' WHERE source = 'miniapp';
UPDATE onboarding_events SET source = 'web' WHERE source = 'miniapp';

CREATE TABLE product_analytics_events_v89 (
    event_key TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('activity', 'useful')),
    source TEXT NOT NULL CHECK (source IN ('web', 'telegram', 'mcp', 'automation', 'unknown')),
    occurred_at TEXT NOT NULL
) WITHOUT ROWID;
INSERT INTO product_analytics_events_v89 (event_key, user_id, kind, source, occurred_at)
SELECT event_key, user_id, kind, source, occurred_at FROM product_analytics_events;
DROP TABLE product_analytics_events;
ALTER TABLE product_analytics_events_v89 RENAME TO product_analytics_events;
CREATE INDEX product_analytics_time_idx ON product_analytics_events(occurred_at, user_id, source, kind);
CREATE INDEX product_analytics_user_idx ON product_analytics_events(user_id, source, occurred_at, kind);

CREATE TABLE onboarding_events_v89 (
    event_key TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    step TEXT NOT NULL CHECK (step IN ('welcome', 'car_profile', 'aha_prompt', 'first_action', 'interface_tour')),
    outcome TEXT NOT NULL CHECK (outcome IN ('viewed', 'completed', 'skipped', 'abandoned', 'sts_scanned', 'action_selected', 'dismissed')),
    detail TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL CHECK (source IN ('web', 'telegram', 'mcp', 'automation', 'unknown')),
    occurred_at TEXT NOT NULL
) WITHOUT ROWID;
INSERT INTO onboarding_events_v89 (event_key, user_id, step, outcome, detail, source, occurred_at)
SELECT event_key, user_id, step, outcome, detail, source, occurred_at FROM onboarding_events;
DROP TABLE onboarding_events;
ALTER TABLE onboarding_events_v89 RENAME TO onboarding_events;
CREATE INDEX onboarding_events_time_idx ON onboarding_events(occurred_at, user_id, step, outcome);
CREATE INDEX onboarding_events_user_idx ON onboarding_events(user_id, step, outcome, occurred_at);
