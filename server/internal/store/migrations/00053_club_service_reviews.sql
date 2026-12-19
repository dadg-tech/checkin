-- +goose Up
CREATE TABLE club_service_reviews (
    service_id TEXT NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    stars INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
    highlight TEXT NOT NULL CHECK (highlight IN ('', 'solved', 'unresolved', 'on_time', 'late', 'as_quoted', 'over_budget')),
    PRIMARY KEY (service_id, user_id)
);

-- +goose Down
DROP TABLE club_service_reviews;
