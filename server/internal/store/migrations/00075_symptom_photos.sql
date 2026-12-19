-- +goose Up
-- Symptom diary accepts still photos alongside voice and video notes.
CREATE TABLE symptoms_photos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    recorded_date TEXT NOT NULL,
    odometer_km INTEGER CHECK (odometer_km > 0),
    note TEXT NOT NULL CHECK (length(note) BETWEEN 1 AND 500),
    file_path TEXT UNIQUE,
    content_type TEXT CHECK (content_type IN (
        'audio/ogg', 'audio/mpeg', 'audio/wav', 'audio/mp4', 'video/mp4',
        'image/jpeg', 'image/png', 'image/webp'
    )),
    file_digest BLOB,
    idempotency_key TEXT,
    service_zones TEXT NOT NULL DEFAULT '[]' CHECK (json_type(service_zones) = 'array'),
    CHECK ((file_path IS NULL) = (content_type IS NULL)),
    UNIQUE (car_id, idempotency_key)
);

INSERT INTO symptoms_photos (
    id, car_id, recorded_date, odometer_km, note, file_path, content_type,
    file_digest, idempotency_key, service_zones
)
SELECT id, car_id, recorded_date, odometer_km, note, file_path, content_type,
       file_digest, idempotency_key, service_zones
FROM symptoms;

DROP TABLE symptoms;
ALTER TABLE symptoms_photos RENAME TO symptoms;
CREATE INDEX symptoms_car_date ON symptoms(car_id, recorded_date DESC, id DESC);

-- +goose Down
-- Refuse a lossy downgrade. The previous binary can run on the expanded schema.
CREATE TEMP TABLE symptoms_downgrade_guard (
    compatible INTEGER CONSTRAINT preserve_symptom_photos CHECK (compatible = 1)
);
INSERT INTO symptoms_downgrade_guard
SELECT NOT EXISTS (SELECT 1 FROM symptoms WHERE content_type LIKE 'image/%');
DROP TABLE symptoms_downgrade_guard;

CREATE TABLE symptoms_previous (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    recorded_date TEXT NOT NULL,
    odometer_km INTEGER CHECK (odometer_km > 0),
    note TEXT NOT NULL CHECK (length(note) BETWEEN 1 AND 500),
    file_path TEXT UNIQUE,
    content_type TEXT CHECK (content_type IN ('audio/ogg', 'audio/mpeg', 'audio/wav', 'audio/mp4', 'video/mp4')),
    file_digest BLOB,
    idempotency_key TEXT,
    service_zones TEXT NOT NULL DEFAULT '[]' CHECK (json_type(service_zones) = 'array'),
    CHECK ((file_path IS NULL) = (content_type IS NULL)),
    UNIQUE (car_id, idempotency_key)
);

INSERT INTO symptoms_previous (
    id, car_id, recorded_date, odometer_km, note, file_path, content_type,
    file_digest, idempotency_key, service_zones
)
SELECT id, car_id, recorded_date, odometer_km, note, file_path, content_type,
       file_digest, idempotency_key, service_zones
FROM symptoms;

DROP TABLE symptoms;
ALTER TABLE symptoms_previous RENAME TO symptoms;
CREATE INDEX symptoms_car_date ON symptoms(car_id, recorded_date DESC, id DESC);
