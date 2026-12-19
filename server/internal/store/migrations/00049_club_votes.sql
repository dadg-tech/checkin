-- +goose Up
CREATE TABLE club_votes (
    poll_id TEXT NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    option_id TEXT NOT NULL,
    PRIMARY KEY (poll_id, user_id)
);
CREATE INDEX club_votes_totals ON club_votes(poll_id, option_id);

-- +goose Down
DROP TABLE club_votes;
