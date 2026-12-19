-- +goose Up
CREATE TABLE calendar_feeds (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    car_id INTEGER REFERENCES cars(id) ON DELETE CASCADE,
    digest BLOB NOT NULL UNIQUE CHECK (length(digest) = 32),
    include_maintenance INTEGER NOT NULL DEFAULT 1 CHECK (include_maintenance IN (0, 1)),
    include_insurance INTEGER NOT NULL DEFAULT 1 CHECK (include_insurance IN (0, 1)),
    include_warranties INTEGER NOT NULL DEFAULT 1 CHECK (include_warranties IN (0, 1)),
    include_tires INTEGER NOT NULL DEFAULT 1 CHECK (include_tires IN (0, 1)),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revoked_at INTEGER
);

CREATE INDEX calendar_feeds_car_idx ON calendar_feeds(car_id) WHERE car_id IS NOT NULL;

-- +goose StatementBegin
CREATE TRIGGER cars_revoke_calendar_feed
AFTER UPDATE OF archived_at ON cars
WHEN NEW.archived_at IS NOT NULL
BEGIN
    UPDATE calendar_feeds
    SET revoked_at = unixepoch(), updated_at = unixepoch()
    WHERE car_id = NEW.id AND revoked_at IS NULL;
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER cars_revoke_calendar_feed;
DROP INDEX calendar_feeds_car_idx;
DROP TABLE calendar_feeds;
