-- +goose Up
-- Keep the original booked option intact when the service revises its quote.
ALTER TABLE pilot_requests ADD COLUMN revision TEXT
    CHECK (revision IS NULL OR (state = 'booked' AND json_valid(revision)));
ALTER TABLE pilot_requests ADD COLUMN agreement TEXT
    CHECK (agreement IS NULL OR json_valid(agreement));

CREATE TABLE pilot_declines (
    request_id INTEGER NOT NULL REFERENCES pilot_requests(id) ON DELETE CASCADE,
    partner_id TEXT NOT NULL,
    PRIMARY KEY (request_id, partner_id)
);

-- +goose Down
DROP TABLE pilot_declines;
ALTER TABLE pilot_requests DROP COLUMN agreement;
ALTER TABLE pilot_requests DROP COLUMN revision;
