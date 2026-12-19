-- +goose Up
CREATE TABLE ai_usage_monthly (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    car_id INTEGER NOT NULL DEFAULT 0,
    bucket TEXT NOT NULL CHECK (bucket IN ('text', 'studio')),
    month TEXT NOT NULL,
    used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, car_id, bucket, month)
);

CREATE TABLE ai_call_metrics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    feature TEXT NOT NULL,
    model TEXT NOT NULL,
    provider_host TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('ok', 'error', 'fallback')),
    latency_ms INTEGER NOT NULL DEFAULT 0,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    confirmed INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX ai_call_metrics_created_at ON ai_call_metrics(created_at);

-- +goose Down
DROP TABLE ai_call_metrics;
DROP TABLE ai_usage_monthly;
