-- +goose Up
ALTER TABLE users ADD COLUMN notify_ai_insights INTEGER NOT NULL DEFAULT 0 CHECK (notify_ai_insights IN (0, 1));

CREATE TABLE ai_digest_insights (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    period_key TEXT NOT NULL,
    summary_text TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (car_id, kind, period_key)
);

-- +goose Down
DROP TABLE ai_digest_insights;
ALTER TABLE users DROP COLUMN notify_ai_insights;
