-- +goose Up
CREATE TABLE car_recall_checks (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    campaign_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('not_affected', 'completed', 'planned')),
    checked_at TEXT NOT NULL,
    created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    PRIMARY KEY (car_id, campaign_id)
);

CREATE INDEX car_recall_checks_author ON car_recall_checks(created_by_user_id);

-- +goose Down
DROP TABLE car_recall_checks;
