-- +goose Up
CREATE TABLE pilot_recipients (
    partner_id TEXT PRIMARY KEY,
    telegram_id INTEGER NOT NULL,
    kind TEXT NOT NULL
);

CREATE TABLE pilot_notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    request_id INTEGER NOT NULL REFERENCES pilot_requests(id) ON DELETE CASCADE,
    partner_id TEXT,
    event TEXT NOT NULL,
    retries INTEGER NOT NULL DEFAULT 0,
    due INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX pilot_notifications_due ON pilot_notifications(due);

-- +goose StatementBegin
CREATE TRIGGER pilot_new AFTER INSERT ON pilot_requests BEGIN
    INSERT INTO pilot_notifications(request_id,partner_id,event)
        SELECT NEW.id,value,'open' FROM json_each(NEW.draft,'$.partners');
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER pilot_bid AFTER INSERT ON pilot_offers BEGIN
    INSERT INTO pilot_notifications(request_id,event) VALUES(NEW.request_id,'offer');
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER pilot_visit AFTER UPDATE OF state ON pilot_requests WHEN NEW.state <> OLD.state BEGIN
    INSERT INTO pilot_notifications(request_id,event)
        SELECT NEW.id,'reported' WHERE NEW.state='reported';
    INSERT INTO pilot_notifications(request_id,partner_id,event)
        SELECT DISTINCT NEW.id,o.partner_id,
            CASE WHEN OLD.state='reported' AND NEW.state='booked' THEN 'rejected' ELSE NEW.state END
        FROM pilot_offers o WHERE o.request_id=NEW.id AND NEW.state<>'reported' AND
            (o.id=json_extract(NEW.booking,'$.offerId') OR
             (OLD.state<>'reported' AND o.id IN
                 (SELECT json_extract(value,'$.offerId') FROM json_each(NEW.booking,'$.purchases'))));
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER pilot_visit;
DROP TRIGGER pilot_bid;
DROP TRIGGER pilot_new;
DROP TABLE pilot_notifications;
DROP TABLE pilot_recipients;
