-- +goose Up
-- Existing name_key values denote positions with unspecified side and axle.
-- The original unique index still protects one installation per work/position.
ALTER TABLE installed_parts ADD COLUMN manufacturer TEXT NOT NULL DEFAULT '' CHECK (length(manufacturer) <= 80);
ALTER TABLE installed_parts ADD COLUMN side TEXT NOT NULL DEFAULT '' CHECK (side IN ('', 'left', 'right'));
ALTER TABLE installed_parts ADD COLUMN axle TEXT NOT NULL DEFAULT '' CHECK (axle IN ('', 'front', 'rear'));

CREATE TABLE part_candidates (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    zone TEXT NOT NULL CHECK (zone IN ('engine', 'transmission', 'front', 'rear', 'brakes', 'wheels', 'body', 'electrical')),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    name_key TEXT NOT NULL,
    side TEXT NOT NULL CHECK (side IN ('', 'left', 'right')),
    axle TEXT NOT NULL CHECK (axle IN ('', 'front', 'rear')),
    manufacturer TEXT NOT NULL CHECK (length(manufacturer) <= 80),
    sku TEXT NOT NULL CHECK (length(sku) BETWEEN 1 AND 80),
    purchase_url TEXT NOT NULL CHECK (length(purchase_url) <= 2048),
    saved_at TEXT NOT NULL,
    PRIMARY KEY (car_id, id),
    UNIQUE (car_id, zone, name_key, manufacturer, sku)
);

-- +goose Down
-- Refuse a lossy downgrade. The previous binary can run on the expanded schema.
CREATE TEMP TABLE parts_downgrade_guard (
    compatible INTEGER CONSTRAINT preserve_part_positions_and_plan CHECK (compatible = 1)
);
INSERT INTO parts_downgrade_guard
SELECT NOT EXISTS (SELECT 1 FROM part_candidates) AND
       NOT EXISTS (SELECT 1 FROM installed_parts WHERE side <> '' OR axle <> '' OR manufacturer <> '');
DROP TABLE parts_downgrade_guard;
DROP TABLE part_candidates;
ALTER TABLE installed_parts DROP COLUMN axle;
ALTER TABLE installed_parts DROP COLUMN side;
ALTER TABLE installed_parts DROP COLUMN manufacturer;
