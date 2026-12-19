-- +goose Up
CREATE TABLE pilot_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('maintenance','issue','wash','detailing')),
    source_id INTEGER NOT NULL,
    source_version TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    draft TEXT NOT NULL CHECK(json_valid(draft)),
    title TEXT NOT NULL,
    vehicle TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('open','booked','reported','confirmed','cancelled')),
    booking TEXT CHECK(booking IS NULL OR json_valid(booking)),
    report TEXT CHECK(report IS NULL OR json_valid(report)),
    log_id INTEGER REFERENCES service_logs(id) ON DELETE SET NULL,
    pass_id INTEGER,
    UNIQUE(car_id, idempotency_key),
    UNIQUE(car_id, id),
    FOREIGN KEY(car_id, log_id) REFERENCES service_logs(car_id, id),
    FOREIGN KEY(car_id, pass_id) REFERENCES pilot_requests(car_id, id),
    CHECK ((kind IN ('maintenance','issue') AND source_id > 0) OR (kind IN ('wash','detailing') AND source_id = 0)),
    CHECK ((state IN ('reported','confirmed')) = (report IS NOT NULL)),
    CHECK (state NOT IN ('booked','reported','confirmed') OR booking IS NOT NULL)
);
CREATE UNIQUE INDEX pilot_active_work ON pilot_requests(car_id, kind, source_id)
    WHERE source_id > 0 AND state IN ('open','booked','reported');
CREATE INDEX pilot_pass ON pilot_requests(car_id, pass_id);

CREATE TABLE pilot_offers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    request_id INTEGER NOT NULL REFERENCES pilot_requests(id) ON DELETE CASCADE,
    partner_id TEXT NOT NULL,
    payload TEXT NOT NULL CHECK(json_valid(payload))
);
CREATE INDEX pilot_request_offers ON pilot_offers(request_id);

CREATE TABLE pilot_slots (
    partner_id TEXT NOT NULL,
    slot TEXT NOT NULL,
    request_id INTEGER UNIQUE NOT NULL REFERENCES pilot_requests(id) ON DELETE CASCADE,
    PRIMARY KEY(partner_id, slot)
);

CREATE TABLE pilot_updates (
    partner_id TEXT NOT NULL,
    update_id INTEGER NOT NULL,
    PRIMARY KEY(partner_id, update_id)
);

-- +goose Down
DROP TABLE pilot_updates;
DROP TABLE pilot_slots;
DROP TABLE pilot_offers;
DROP TABLE pilot_requests;
