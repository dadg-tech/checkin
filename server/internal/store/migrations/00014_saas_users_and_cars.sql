-- +goose Up
PRAGMA defer_foreign_keys = ON;

CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    telegram_id INTEGER UNIQUE CHECK (telegram_id > 0),
    display_name TEXT NOT NULL DEFAULT '',
    plan TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro')),
    car_limit INTEGER NOT NULL DEFAULT 1 CHECK (car_limit >= 1),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

-- Keep the previous tables until every record has been copied.
ALTER TABLE cars RENAME TO cars_v13;
ALTER TABLE expenses RENAME TO expenses_v13;
ALTER TABLE maintenance_items RENAME TO maintenance_items_v13;
ALTER TABLE car_issues RENAME TO car_issues_v13;
ALTER TABLE service_logs RENAME TO service_logs_v13;
ALTER TABLE odometer_readings RENAME TO odometer_readings_v13;
ALTER TABLE reminder_deliveries RENAME TO reminder_deliveries_v13;
ALTER TABLE attachments RENAME TO attachments_v13;
ALTER TABLE expense_templates RENAME TO expense_templates_v13;
ALTER TABLE telegram_chat_state RENAME TO telegram_chat_state_v13;
ALTER TABLE mcp_tokens RENAME TO mcp_tokens_v13;
ALTER TABLE tire_sets RENAME TO tire_sets_v13;
ALTER TABLE tire_changeovers RENAME TO tire_changeovers_v13;
ALTER TABLE car_passport_items RENAME TO car_passport_items_v13;
ALTER TABLE telegram_intake_batches RENAME TO telegram_intake_batches_v13;

CREATE TABLE cars (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    archived_at TEXT,
    name TEXT NOT NULL,
    spec TEXT NOT NULL DEFAULT '',
    plate TEXT NOT NULL DEFAULT '',
    vin TEXT NOT NULL DEFAULT '',
    odometer_km INTEGER NOT NULL DEFAULT 0,
    odometer_updated_at TEXT,
    photo_path TEXT,
    photo_content_type TEXT,
    photo_updated_at TEXT,
    photo_focal_y INTEGER NOT NULL DEFAULT 50 CHECK (photo_focal_y BETWEEN 0 AND 100),
    photo_style TEXT NOT NULL DEFAULT 'cover' CHECK (photo_style IN ('cover', 'studio')),
    updated_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (user_id, id)
);

CREATE TABLE expenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    entry_date TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('fuel', 'service', 'wash', 'parking', 'insurance', 'other')),
    amount_kopecks INTEGER NOT NULL CHECK (amount_kopecks > 0),
    liters_ml INTEGER CHECK (liters_ml > 0),
    odometer_km INTEGER CHECK (odometer_km > 0),
    is_full_tank INTEGER NOT NULL DEFAULT 1 CHECK (is_full_tank IN (0, 1)),
    missed_previous INTEGER NOT NULL DEFAULT 0 CHECK (missed_previous IN (0, 1)),
    comment TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'qr', 'photo', 'voice')),
    idempotency_key TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (car_id, id),
    UNIQUE (car_id, idempotency_key)
);

CREATE TABLE maintenance_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('service', 'document')),
    title TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    interval_months INTEGER CHECK (interval_months BETWEEN 1 AND 120),
    interval_km INTEGER CHECK (interval_km BETWEEN 100 AND 500000),
    last_done_date TEXT,
    last_done_odometer_km INTEGER CHECK (last_done_odometer_km > 0),
    due_date TEXT,
    due_odometer_km INTEGER CHECK (due_odometer_km > 0),
    remind_days_before INTEGER NOT NULL CHECK (remind_days_before BETWEEN 0 AND 365),
    remind_km_before INTEGER NOT NULL CHECK (remind_km_before BETWEEN 0 AND 50000),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    expected_amount_kopecks INTEGER CHECK (expected_amount_kopecks BETWEEN 0 AND 10000000000),
    UNIQUE (car_id, id)
);

-- Optional links use SET NULL on the linked ID and a composite key to enforce car ownership.
CREATE TABLE car_issues (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    severity TEXT NOT NULL CHECK (severity IN ('low', 'medium', 'high')),
    status TEXT NOT NULL CHECK (status IN ('open', 'resolved')),
    reported_date TEXT NOT NULL,
    reported_odometer_km INTEGER CHECK (reported_odometer_km > 0),
    maintenance_item_id INTEGER REFERENCES maintenance_items(id) ON DELETE SET NULL,
    resolved_at TEXT,
    resolved_log_id INTEGER REFERENCES service_logs(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    mcp_request_key TEXT,
    UNIQUE (car_id, id),
    UNIQUE (car_id, mcp_request_key),
    FOREIGN KEY (car_id, maintenance_item_id) REFERENCES maintenance_items(car_id, id),
    FOREIGN KEY (car_id, resolved_log_id) REFERENCES service_logs(car_id, id)
);

CREATE TABLE service_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('service', 'repair', 'document')),
    title TEXT NOT NULL,
    done_date TEXT NOT NULL,
    odometer_km INTEGER CHECK (odometer_km > 0),
    amount_kopecks INTEGER CHECK (amount_kopecks > 0),
    comment TEXT NOT NULL DEFAULT '',
    maintenance_item_id INTEGER REFERENCES maintenance_items(id) ON DELETE SET NULL,
    issue_id INTEGER REFERENCES car_issues(id) ON DELETE SET NULL,
    expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
    idempotency_key TEXT,
    idempotency_scope TEXT,
    idempotency_response BLOB,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (car_id, id),
    UNIQUE (car_id, expense_id),
    UNIQUE (car_id, idempotency_key),
    FOREIGN KEY (car_id, maintenance_item_id) REFERENCES maintenance_items(car_id, id),
    FOREIGN KEY (car_id, issue_id) REFERENCES car_issues(car_id, id),
    FOREIGN KEY (car_id, expense_id) REFERENCES expenses(car_id, id)
);

CREATE TABLE odometer_readings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    odometer_km INTEGER NOT NULL CHECK (odometer_km > 0),
    recorded_date TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('manual', 'expense', 'service')),
    expense_id INTEGER,
    service_log_id INTEGER,
    created_at TEXT NOT NULL,
    mcp_request_key TEXT,
    UNIQUE (car_id, id),
    UNIQUE (car_id, expense_id),
    UNIQUE (car_id, service_log_id),
    UNIQUE (car_id, mcp_request_key),
    FOREIGN KEY (car_id, expense_id) REFERENCES expenses(car_id, id) ON DELETE CASCADE,
    FOREIGN KEY (car_id, service_log_id) REFERENCES service_logs(car_id, id) ON DELETE CASCADE
);

CREATE TABLE reminder_deliveries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    maintenance_item_id INTEGER NOT NULL,
    stage TEXT NOT NULL CHECK (stage IN ('due_soon', 'overdue')),
    dedup_key TEXT NOT NULL,
    due_date TEXT,
    due_odometer_km INTEGER,
    telegram_message_id INTEGER,
    sent_at TEXT NOT NULL,
    UNIQUE (car_id, dedup_key),
    FOREIGN KEY (car_id, maintenance_item_id) REFERENCES maintenance_items(car_id, id) ON DELETE CASCADE
);

CREATE TABLE attachments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    expense_id INTEGER,
    service_log_id INTEGER,
    file_path TEXT NOT NULL UNIQUE,
    original_name TEXT NOT NULL DEFAULT '',
    content_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
    created_at TEXT NOT NULL,
    CHECK (
        (expense_id IS NOT NULL AND service_log_id IS NULL) OR
        (expense_id IS NULL AND service_log_id IS NOT NULL)
    ),
    UNIQUE (car_id, id),
    FOREIGN KEY (car_id, expense_id) REFERENCES expenses(car_id, id) ON DELETE CASCADE,
    FOREIGN KEY (car_id, service_log_id) REFERENCES service_logs(car_id, id) ON DELETE CASCADE
);

CREATE TABLE expense_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
    category TEXT NOT NULL CHECK (category IN ('fuel', 'service', 'wash', 'parking', 'insurance', 'other')),
    amount_kopecks INTEGER CHECK (amount_kopecks > 0),
    liters_ml INTEGER CHECK (liters_ml > 0),
    comment TEXT NOT NULL DEFAULT '',
    use_count INTEGER NOT NULL DEFAULT 0 CHECK (use_count >= 0),
    last_used_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    idempotency_key TEXT,
    UNIQUE (car_id, idempotency_key)
);

CREATE TABLE car_passport_items (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK (position >= 0),
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (car_id, position)
);

CREATE TABLE tire_sets (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    season TEXT NOT NULL CHECK (season IN ('summer', 'winter')),
    model TEXT NOT NULL DEFAULT '',
    size TEXT NOT NULL DEFAULT '',
    purchase_date TEXT,
    storage_location TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (car_id, season)
) WITHOUT ROWID;

CREATE TABLE tire_changeovers (
    id INTEGER PRIMARY KEY,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    season TEXT NOT NULL,
    date TEXT NOT NULL,
    odometer_km INTEGER NOT NULL CHECK (odometer_km BETWEEN 1 AND 9999999),
    UNIQUE (car_id, date, odometer_km),
    FOREIGN KEY (car_id, season) REFERENCES tire_sets(car_id, season)
);

CREATE TABLE telegram_intake_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    chat_id INTEGER NOT NULL,
    expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
    attachment_id INTEGER REFERENCES attachments(id) ON DELETE SET NULL,
    reading_id INTEGER REFERENCES odometer_readings(id) ON DELETE SET NULL,
    service_log_ids TEXT NOT NULL DEFAULT '[]',
    maintenance_snapshots TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    FOREIGN KEY (car_id, expense_id) REFERENCES expenses(car_id, id),
    FOREIGN KEY (car_id, attachment_id) REFERENCES attachments(car_id, id),
    FOREIGN KEY (car_id, reading_id) REFERENCES odometer_readings(car_id, id)
);
CREATE UNIQUE INDEX telegram_intake_batches_car_chat_idx ON telegram_intake_batches(car_id, chat_id, id DESC);

CREATE TABLE telegram_chat_state (
    chat_id INTEGER PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    active_car_id INTEGER REFERENCES cars(id) ON DELETE SET NULL,
    menu_configured_at TEXT,
    mode TEXT NOT NULL DEFAULT 'idle' CHECK (mode IN ('idle', 'clarify_expense', 'pending_photo', 'confirm_template')),
    draft_json TEXT NOT NULL DEFAULT '{}',
    pending_file_path TEXT,
    pending_file_name TEXT,
    pending_content_type TEXT,
    pending_size_bytes INTEGER,
    last_expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
    last_attachment_id INTEGER REFERENCES attachments(id) ON DELETE SET NULL,
    last_intake_batch_id INTEGER REFERENCES telegram_intake_batches(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL,
    CHECK (active_car_id IS NULL OR user_id IS NOT NULL),
    FOREIGN KEY (user_id, active_car_id) REFERENCES cars(user_id, id),
    FOREIGN KEY (active_car_id, last_expense_id) REFERENCES expenses(car_id, id),
    FOREIGN KEY (active_car_id, last_attachment_id) REFERENCES attachments(car_id, id),
    FOREIGN KEY (active_car_id, chat_id, last_intake_batch_id) REFERENCES telegram_intake_batches(car_id, chat_id, id)
);

CREATE TABLE mcp_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    legacy_owner_id INTEGER,
    name TEXT NOT NULL,
    digest BLOB NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    CHECK ((user_id IS NULL) <> (legacy_owner_id IS NULL))
);

-- +goose StatementBegin
CREATE TRIGGER cars_seed_tire_sets
AFTER INSERT ON cars
BEGIN
    INSERT INTO tire_sets (car_id, season) VALUES (NEW.id, 'summer'), (NEW.id, 'winter');
END;
-- +goose StatementEnd

-- Default-only seasonal rows from v10 are not a garage. Real tire edits and changeovers are.
INSERT INTO users (id, created_at, updated_at)
SELECT 1, COALESCE((SELECT updated_at FROM cars_v13), CURRENT_TIMESTAMP),
          COALESCE((SELECT updated_at FROM cars_v13), CURRENT_TIMESTAMP)
WHERE EXISTS (SELECT 1 FROM cars_v13)
   OR EXISTS (SELECT 1 FROM expenses_v13)
   OR EXISTS (SELECT 1 FROM maintenance_items_v13)
   OR EXISTS (SELECT 1 FROM car_issues_v13)
   OR EXISTS (SELECT 1 FROM service_logs_v13)
   OR EXISTS (SELECT 1 FROM odometer_readings_v13)
   OR EXISTS (SELECT 1 FROM reminder_deliveries_v13)
   OR EXISTS (SELECT 1 FROM attachments_v13)
   OR EXISTS (SELECT 1 FROM expense_templates_v13)
   OR EXISTS (SELECT 1 FROM telegram_chat_state_v13)
   OR EXISTS (SELECT 1 FROM mcp_tokens_v13)
   OR EXISTS (SELECT 1 FROM car_passport_items_v13)
   OR EXISTS (SELECT 1 FROM tire_changeovers_v13)
   OR EXISTS (SELECT 1 FROM telegram_intake_batches_v13)
   OR EXISTS (
        SELECT 1 FROM tire_sets_v13
        WHERE model <> '' OR size <> '' OR (purchase_date IS NOT NULL AND purchase_date <> '') OR storage_location <> ''
   );

INSERT INTO cars (
    user_id, created_at, id, name, spec, plate, vin, odometer_km, odometer_updated_at,
    photo_path, photo_content_type, photo_updated_at, photo_focal_y, photo_style, updated_at
)
SELECT 1, updated_at, id, name, spec, plate, vin, odometer_km, odometer_updated_at,
       photo_path, photo_content_type, photo_updated_at, photo_focal_y, photo_style, updated_at
FROM cars_v13;
INSERT INTO cars (id, user_id, name, created_at, updated_at)
SELECT 1, id, 'Мой автомобиль', created_at, updated_at
FROM users WHERE NOT EXISTS (SELECT 1 FROM cars);

-- Existing cars inserted above are seeded by cars_seed_tire_sets. Fill any gap, then keep edited sets.
INSERT INTO tire_sets (car_id, season)
SELECT cars.id, 'summer' FROM cars
WHERE NOT EXISTS (SELECT 1 FROM tire_sets WHERE car_id = cars.id AND season = 'summer');
INSERT INTO tire_sets (car_id, season)
SELECT cars.id, 'winter' FROM cars
WHERE NOT EXISTS (SELECT 1 FROM tire_sets WHERE car_id = cars.id AND season = 'winter');
UPDATE tire_sets
SET model = (SELECT old.model FROM tire_sets_v13 AS old WHERE old.season = tire_sets.season),
    size = (SELECT old.size FROM tire_sets_v13 AS old WHERE old.season = tire_sets.season),
    purchase_date = (SELECT old.purchase_date FROM tire_sets_v13 AS old WHERE old.season = tire_sets.season),
    storage_location = (SELECT old.storage_location FROM tire_sets_v13 AS old WHERE old.season = tire_sets.season)
WHERE car_id = 1
  AND EXISTS (SELECT 1 FROM tire_sets_v13 AS old WHERE old.season = tire_sets.season);
INSERT INTO tire_changeovers (id, car_id, season, date, odometer_km)
SELECT old.id, 1, old.season, old.date, old.odometer_km
FROM tire_changeovers_v13 AS old
WHERE EXISTS (SELECT 1 FROM tire_sets WHERE car_id = 1 AND season = old.season);

INSERT INTO car_passport_items (car_id, position, key, value)
SELECT items.car_id, items.position, items.key, items.value
FROM car_passport_items_v13 AS items
JOIN cars ON cars.id = items.car_id;

INSERT INTO expenses (
    car_id, id, entry_date, category, amount_kopecks, liters_ml, odometer_km,
    is_full_tank, missed_previous, comment, source, idempotency_key, created_at, updated_at
)
SELECT 1, id, entry_date, category, amount_kopecks, liters_ml, odometer_km,
       is_full_tank, missed_previous, comment, source, idempotency_key, created_at, updated_at
FROM expenses_v13;

INSERT INTO maintenance_items (
    car_id, id, kind, title, notes, interval_months, interval_km, last_done_date, last_done_odometer_km,
    due_date, due_odometer_km, remind_days_before, remind_km_before, created_at, updated_at, expected_amount_kopecks
)
SELECT 1, id, kind, title, notes, interval_months, interval_km, last_done_date, last_done_odometer_km,
       due_date, due_odometer_km, remind_days_before, remind_km_before, created_at, updated_at, expected_amount_kopecks
FROM maintenance_items_v13;

INSERT INTO car_issues (
    car_id, id, title, description, severity, status, reported_date, reported_odometer_km,
    maintenance_item_id, resolved_at, resolved_log_id, created_at, updated_at, mcp_request_key
)
SELECT 1, id, title, description, severity, status, reported_date, reported_odometer_km,
       maintenance_item_id, resolved_at, resolved_log_id, created_at, updated_at, mcp_request_key
FROM car_issues_v13;

INSERT INTO service_logs (
    car_id, id, kind, title, done_date, odometer_km, amount_kopecks, comment, maintenance_item_id, issue_id,
    expense_id, idempotency_key, idempotency_scope, idempotency_response, created_at, updated_at
)
SELECT 1, id, kind, title, done_date, odometer_km, amount_kopecks, comment, maintenance_item_id, issue_id,
       expense_id, idempotency_key, idempotency_scope, idempotency_response, created_at, updated_at
FROM service_logs_v13;

INSERT INTO odometer_readings (car_id, id, odometer_km, recorded_date, source, expense_id, service_log_id, created_at, mcp_request_key)
SELECT 1, id, odometer_km, recorded_date, source, expense_id, service_log_id, created_at, mcp_request_key
FROM odometer_readings_v13;

INSERT INTO reminder_deliveries (car_id, id, maintenance_item_id, stage, dedup_key, due_date, due_odometer_km, telegram_message_id, sent_at)
SELECT 1, id, maintenance_item_id, stage, dedup_key, due_date, due_odometer_km, telegram_message_id, sent_at
FROM reminder_deliveries_v13;

INSERT INTO attachments (car_id, id, expense_id, service_log_id, file_path, original_name, content_type, size_bytes, created_at)
SELECT 1, id, expense_id, service_log_id, file_path, original_name, content_type, size_bytes, created_at
FROM attachments_v13;

INSERT INTO expense_templates (
    car_id, id, name, category, amount_kopecks, liters_ml, comment, use_count, last_used_at, created_at, updated_at, idempotency_key
)
SELECT 1, id, name, category, amount_kopecks, liters_ml, comment, use_count, last_used_at, created_at, updated_at, idempotency_key
FROM expense_templates_v13;

INSERT INTO telegram_intake_batches (
    id, car_id, chat_id, expense_id, attachment_id, reading_id, service_log_ids, maintenance_snapshots, created_at
)
SELECT id, 1, chat_id, expense_id, attachment_id, reading_id, service_log_ids, maintenance_snapshots, created_at
FROM telegram_intake_batches_v13
WHERE EXISTS (SELECT 1 FROM cars WHERE id = 1);

INSERT INTO telegram_chat_state (
    chat_id, mode, draft_json, pending_file_path, pending_file_name, pending_content_type, pending_size_bytes,
    last_expense_id, last_attachment_id, last_intake_batch_id, updated_at
)
SELECT chat_id, mode, draft_json, pending_file_path, pending_file_name, pending_content_type, pending_size_bytes,
       last_expense_id, last_attachment_id,
       CASE WHEN EXISTS (
           SELECT 1 FROM telegram_intake_batches AS batches
           WHERE batches.id = telegram_chat_state_v13.last_intake_batch_id
             AND batches.chat_id = telegram_chat_state_v13.chat_id
       ) THEN last_intake_batch_id END,
       updated_at
FROM telegram_chat_state_v13;

INSERT INTO mcp_tokens (id, legacy_owner_id, name, digest, created_at, expires_at)
SELECT id, owner_id, name, digest, created_at, expires_at
FROM mcp_tokens_v13;

-- Keep high-water marks even when the highest rows have been deleted.
INSERT INTO sqlite_sequence(name, seq)
SELECT substr(old.name, 1, length(old.name) - 4), old.seq
FROM sqlite_sequence AS old
WHERE substr(old.name, -4) = '_v13'
  AND NOT EXISTS (
      SELECT 1 FROM sqlite_sequence AS current
      WHERE current.name || '_v13' = old.name
  );
UPDATE sqlite_sequence
SET seq = max(seq, COALESCE((SELECT old.seq FROM sqlite_sequence AS old WHERE old.name = sqlite_sequence.name || '_v13'), seq))
WHERE substr(name, -4) <> '_v13';

-- Break the cycle between service logs and resolved issues in the copied tables.
DELETE FROM service_logs_v13;
DELETE FROM car_issues_v13;
DROP TABLE telegram_chat_state_v13;
DROP TABLE telegram_intake_batches_v13;
DROP TABLE attachments_v13;
DROP TABLE reminder_deliveries_v13;
DROP TABLE odometer_readings_v13;
DROP TABLE tire_changeovers_v13;
DROP TABLE tire_sets_v13;
DROP TABLE car_passport_items_v13;
DROP TABLE service_logs_v13;
DROP TABLE car_issues_v13;
DROP TABLE maintenance_items_v13;
DROP TABLE expenses_v13;
DROP TABLE expense_templates_v13;
DROP TABLE mcp_tokens_v13;
DROP TABLE cars_v13;

CREATE INDEX cars_active_idx ON cars(user_id, id) WHERE archived_at IS NULL;
CREATE INDEX expenses_date_idx ON expenses(car_id, entry_date DESC, id DESC);
CREATE INDEX expenses_fuel_date_idx ON expenses(car_id, entry_date, id) WHERE category = 'fuel';
CREATE INDEX odometer_readings_latest_idx ON odometer_readings(car_id, recorded_date DESC, odometer_km DESC, id DESC);
CREATE INDEX service_logs_date_idx ON service_logs(car_id, done_date DESC, id DESC);
CREATE INDEX service_logs_maintenance_latest_idx
    ON service_logs(car_id, maintenance_item_id, done_date DESC, id DESC)
    WHERE maintenance_item_id IS NOT NULL;
CREATE INDEX attachments_expense_idx ON attachments(car_id, expense_id) WHERE expense_id IS NOT NULL;
CREATE INDEX attachments_service_log_idx ON attachments(car_id, service_log_id) WHERE service_log_id IS NOT NULL;
CREATE INDEX reminder_deliveries_car_item_idx ON reminder_deliveries(car_id, maintenance_item_id);
CREATE INDEX mcp_tokens_user_idx ON mcp_tokens(user_id, id DESC);

-- +goose StatementBegin
CREATE TRIGGER cars_active_insert
AFTER INSERT ON cars WHEN NEW.archived_at IS NULL
BEGIN
    UPDATE telegram_chat_state SET menu_configured_at = NULL WHERE user_id = NEW.user_id;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER cars_active_update
AFTER UPDATE OF archived_at ON cars
WHEN (OLD.archived_at IS NULL) <> (NEW.archived_at IS NULL)
BEGIN
    UPDATE telegram_chat_state
    SET menu_configured_at = NULL,
        last_intake_batch_id = CASE
            WHEN NEW.archived_at IS NOT NULL AND (
                active_car_id = NEW.id
                OR last_intake_batch_id IN (SELECT id FROM telegram_intake_batches WHERE car_id = NEW.id)
            ) THEN NULL
            ELSE last_intake_batch_id
        END
    WHERE user_id = NEW.user_id;
END;
-- +goose StatementEnd

CREATE TEMP TABLE garage_migration_fk_check (violations INTEGER CHECK (violations = 0));
INSERT INTO garage_migration_fk_check SELECT COUNT(*) FROM pragma_foreign_key_check;
DROP TABLE garage_migration_fk_check;

-- +goose Down
-- The old application can represent an empty garage or one unarchived car with id 1.
-- Fail inside the migration transaction before rewriting anything if data would be lost.
CREATE TEMP TABLE garage_downgrade_guard (
    compatible INTEGER CONSTRAINT garage_requires_single_active_car_1 CHECK (compatible = 1)
);
INSERT INTO garage_downgrade_guard
SELECT
    (SELECT COUNT(*) FROM users) = (SELECT COUNT(*) FROM cars)
    AND (SELECT COUNT(*) FROM users) <= 1
    AND NOT EXISTS (SELECT 1 FROM cars WHERE id <> 1 OR archived_at IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM users WHERE plan <> 'free' OR car_limit <> 1);
DROP TABLE garage_downgrade_guard;

PRAGMA defer_foreign_keys = ON;

DROP TRIGGER cars_seed_tire_sets;
DROP TRIGGER cars_active_insert;
DROP TRIGGER cars_active_update;

ALTER TABLE cars RENAME TO cars_v14;
ALTER TABLE expenses RENAME TO expenses_v14;
ALTER TABLE maintenance_items RENAME TO maintenance_items_v14;
ALTER TABLE car_issues RENAME TO car_issues_v14;
ALTER TABLE service_logs RENAME TO service_logs_v14;
ALTER TABLE odometer_readings RENAME TO odometer_readings_v14;
ALTER TABLE reminder_deliveries RENAME TO reminder_deliveries_v14;
ALTER TABLE attachments RENAME TO attachments_v14;
ALTER TABLE expense_templates RENAME TO expense_templates_v14;
ALTER TABLE telegram_chat_state RENAME TO telegram_chat_state_v14;
ALTER TABLE mcp_tokens RENAME TO mcp_tokens_v14;
ALTER TABLE tire_sets RENAME TO tire_sets_v14;
ALTER TABLE tire_changeovers RENAME TO tire_changeovers_v14;
ALTER TABLE car_passport_items RENAME TO car_passport_items_v14;
ALTER TABLE telegram_intake_batches RENAME TO telegram_intake_batches_v14;

CREATE TABLE cars (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    name TEXT NOT NULL,
    spec TEXT NOT NULL DEFAULT '',
    plate TEXT NOT NULL DEFAULT '',
    vin TEXT NOT NULL DEFAULT '',
    odometer_km INTEGER NOT NULL DEFAULT 0,
    odometer_updated_at TEXT,
    photo_path TEXT,
    photo_content_type TEXT,
    photo_updated_at TEXT,
    photo_focal_y INTEGER NOT NULL DEFAULT 50 CHECK (photo_focal_y BETWEEN 0 AND 100),
    photo_style TEXT NOT NULL DEFAULT 'cover' CHECK (photo_style IN ('cover', 'studio')),
    updated_at TEXT NOT NULL
);

CREATE TABLE expenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entry_date TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('fuel', 'service', 'wash', 'parking', 'insurance', 'other')),
    amount_kopecks INTEGER NOT NULL CHECK (amount_kopecks > 0),
    liters_ml INTEGER CHECK (liters_ml > 0),
    odometer_km INTEGER CHECK (odometer_km > 0),
    is_full_tank INTEGER NOT NULL DEFAULT 1 CHECK (is_full_tank IN (0, 1)),
    missed_previous INTEGER NOT NULL DEFAULT 0 CHECK (missed_previous IN (0, 1)),
    comment TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'qr', 'photo', 'voice')),
    idempotency_key TEXT UNIQUE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE maintenance_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK (kind IN ('service', 'document')),
    title TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    interval_months INTEGER CHECK (interval_months BETWEEN 1 AND 120),
    interval_km INTEGER CHECK (interval_km BETWEEN 100 AND 500000),
    last_done_date TEXT,
    last_done_odometer_km INTEGER CHECK (last_done_odometer_km > 0),
    due_date TEXT,
    due_odometer_km INTEGER CHECK (due_odometer_km > 0),
    remind_days_before INTEGER NOT NULL CHECK (remind_days_before BETWEEN 0 AND 365),
    remind_km_before INTEGER NOT NULL CHECK (remind_km_before BETWEEN 0 AND 50000),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    expected_amount_kopecks INTEGER CHECK (expected_amount_kopecks BETWEEN 0 AND 10000000000)
);

CREATE TABLE car_issues (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    severity TEXT NOT NULL CHECK (severity IN ('low', 'medium', 'high')),
    status TEXT NOT NULL CHECK (status IN ('open', 'resolved')),
    reported_date TEXT NOT NULL,
    reported_odometer_km INTEGER CHECK (reported_odometer_km > 0),
    maintenance_item_id INTEGER REFERENCES maintenance_items(id) ON DELETE SET NULL,
    resolved_at TEXT,
    resolved_log_id INTEGER REFERENCES service_logs(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    mcp_request_key TEXT
);

CREATE TABLE service_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK (kind IN ('service', 'repair', 'document')),
    title TEXT NOT NULL,
    done_date TEXT NOT NULL,
    odometer_km INTEGER CHECK (odometer_km > 0),
    amount_kopecks INTEGER CHECK (amount_kopecks > 0),
    comment TEXT NOT NULL DEFAULT '',
    maintenance_item_id INTEGER REFERENCES maintenance_items(id) ON DELETE SET NULL,
    issue_id INTEGER REFERENCES car_issues(id) ON DELETE SET NULL,
    expense_id INTEGER UNIQUE REFERENCES expenses(id) ON DELETE SET NULL,
    idempotency_key TEXT UNIQUE,
    idempotency_scope TEXT,
    idempotency_response BLOB,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE odometer_readings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    odometer_km INTEGER NOT NULL CHECK (odometer_km > 0),
    recorded_date TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('manual', 'expense', 'service')),
    expense_id INTEGER UNIQUE REFERENCES expenses(id) ON DELETE CASCADE,
    service_log_id INTEGER UNIQUE REFERENCES service_logs(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    mcp_request_key TEXT
);

CREATE TABLE reminder_deliveries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    maintenance_item_id INTEGER NOT NULL REFERENCES maintenance_items(id) ON DELETE CASCADE,
    stage TEXT NOT NULL CHECK (stage IN ('due_soon', 'overdue')),
    dedup_key TEXT NOT NULL UNIQUE,
    due_date TEXT,
    due_odometer_km INTEGER,
    telegram_message_id INTEGER,
    sent_at TEXT NOT NULL
);

CREATE TABLE attachments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    expense_id INTEGER REFERENCES expenses(id) ON DELETE CASCADE,
    service_log_id INTEGER REFERENCES service_logs(id) ON DELETE CASCADE,
    file_path TEXT NOT NULL UNIQUE,
    original_name TEXT NOT NULL DEFAULT '',
    content_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
    created_at TEXT NOT NULL,
    CHECK (
        (expense_id IS NOT NULL AND service_log_id IS NULL) OR
        (expense_id IS NULL AND service_log_id IS NOT NULL)
    )
);

CREATE TABLE expense_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
    category TEXT NOT NULL CHECK (category IN ('fuel', 'service', 'wash', 'parking', 'insurance', 'other')),
    amount_kopecks INTEGER CHECK (amount_kopecks > 0),
    liters_ml INTEGER CHECK (liters_ml > 0),
    comment TEXT NOT NULL DEFAULT '',
    use_count INTEGER NOT NULL DEFAULT 0 CHECK (use_count >= 0),
    last_used_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    idempotency_key TEXT
);

CREATE TABLE car_passport_items (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK (position >= 0),
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (car_id, position)
);

CREATE TABLE tire_sets (
    season TEXT PRIMARY KEY CHECK (season IN ('summer', 'winter')),
    model TEXT NOT NULL DEFAULT '',
    size TEXT NOT NULL DEFAULT '',
    purchase_date TEXT,
    storage_location TEXT NOT NULL DEFAULT ''
) WITHOUT ROWID;

CREATE TABLE tire_changeovers (
    id INTEGER PRIMARY KEY,
    season TEXT NOT NULL REFERENCES tire_sets(season),
    date TEXT NOT NULL,
    odometer_km INTEGER NOT NULL CHECK (odometer_km BETWEEN 1 AND 9999999),
    UNIQUE (date, odometer_km)
);

CREATE TABLE telegram_intake_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id INTEGER NOT NULL,
    expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
    attachment_id INTEGER REFERENCES attachments(id) ON DELETE SET NULL,
    reading_id INTEGER REFERENCES odometer_readings(id) ON DELETE SET NULL,
    service_log_ids TEXT NOT NULL DEFAULT '[]',
    maintenance_snapshots TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
);

CREATE TABLE telegram_chat_state (
    chat_id INTEGER PRIMARY KEY,
    mode TEXT NOT NULL DEFAULT 'idle' CHECK (mode IN ('idle', 'clarify_expense', 'pending_photo', 'confirm_template')),
    draft_json TEXT NOT NULL DEFAULT '{}',
    pending_file_path TEXT,
    pending_file_name TEXT,
    pending_content_type TEXT,
    pending_size_bytes INTEGER,
    last_expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
    last_attachment_id INTEGER REFERENCES attachments(id) ON DELETE SET NULL,
    last_intake_batch_id INTEGER REFERENCES telegram_intake_batches(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE mcp_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    digest BLOB NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);

INSERT INTO cars (
    id, name, spec, plate, vin, odometer_km, odometer_updated_at, photo_path, photo_content_type,
    photo_updated_at, photo_focal_y, photo_style, updated_at
)
SELECT id, name, spec, plate, vin, odometer_km, odometer_updated_at, photo_path, photo_content_type,
       photo_updated_at, photo_focal_y, photo_style, updated_at
FROM cars_v14;

INSERT INTO expenses (
    id, entry_date, category, amount_kopecks, liters_ml, odometer_km, is_full_tank, missed_previous,
    comment, source, idempotency_key, created_at, updated_at
)
SELECT id, entry_date, category, amount_kopecks, liters_ml, odometer_km, is_full_tank, missed_previous,
       comment, source, idempotency_key, created_at, updated_at
FROM expenses_v14;

INSERT INTO maintenance_items (
    id, kind, title, notes, interval_months, interval_km, last_done_date, last_done_odometer_km,
    due_date, due_odometer_km, remind_days_before, remind_km_before, created_at, updated_at, expected_amount_kopecks
)
SELECT id, kind, title, notes, interval_months, interval_km, last_done_date, last_done_odometer_km,
       due_date, due_odometer_km, remind_days_before, remind_km_before, created_at, updated_at, expected_amount_kopecks
FROM maintenance_items_v14;

INSERT INTO car_issues (
    id, title, description, severity, status, reported_date, reported_odometer_km,
    maintenance_item_id, resolved_at, resolved_log_id, created_at, updated_at, mcp_request_key
)
SELECT id, title, description, severity, status, reported_date, reported_odometer_km,
       maintenance_item_id, resolved_at, resolved_log_id, created_at, updated_at, mcp_request_key
FROM car_issues_v14;

INSERT INTO service_logs (
    id, kind, title, done_date, odometer_km, amount_kopecks, comment, maintenance_item_id, issue_id, expense_id,
    idempotency_key, idempotency_scope, idempotency_response, created_at, updated_at
)
SELECT id, kind, title, done_date, odometer_km, amount_kopecks, comment, maintenance_item_id, issue_id, expense_id,
       idempotency_key, idempotency_scope, idempotency_response, created_at, updated_at
FROM service_logs_v14;

INSERT INTO odometer_readings (id, odometer_km, recorded_date, source, expense_id, service_log_id, created_at, mcp_request_key)
SELECT id, odometer_km, recorded_date, source, expense_id, service_log_id, created_at, mcp_request_key
FROM odometer_readings_v14;

INSERT INTO reminder_deliveries (id, maintenance_item_id, stage, dedup_key, due_date, due_odometer_km, telegram_message_id, sent_at)
SELECT id, maintenance_item_id, stage, dedup_key, due_date, due_odometer_km, telegram_message_id, sent_at
FROM reminder_deliveries_v14;

INSERT INTO attachments (id, expense_id, service_log_id, file_path, original_name, content_type, size_bytes, created_at)
SELECT id, expense_id, service_log_id, file_path, original_name, content_type, size_bytes, created_at
FROM attachments_v14;

INSERT INTO expense_templates (id, name, category, amount_kopecks, liters_ml, comment, use_count, last_used_at, created_at, updated_at, idempotency_key)
SELECT id, name, category, amount_kopecks, liters_ml, comment, use_count, last_used_at, created_at, updated_at, idempotency_key
FROM expense_templates_v14;

INSERT INTO car_passport_items (car_id, position, key, value)
SELECT car_id, position, key, value FROM car_passport_items_v14;

INSERT INTO tire_sets (season, model, size, purchase_date, storage_location)
SELECT season, model, size, purchase_date, storage_location
FROM tire_sets_v14
WHERE car_id = (SELECT id FROM cars_v14 LIMIT 1);
INSERT INTO tire_sets (season) SELECT 'summer' WHERE NOT EXISTS (SELECT 1 FROM tire_sets WHERE season = 'summer');
INSERT INTO tire_sets (season) SELECT 'winter' WHERE NOT EXISTS (SELECT 1 FROM tire_sets WHERE season = 'winter');

INSERT INTO tire_changeovers (id, season, date, odometer_km)
SELECT id, season, date, odometer_km FROM tire_changeovers_v14;

INSERT INTO telegram_intake_batches (
    id, chat_id, expense_id, attachment_id, reading_id, service_log_ids, maintenance_snapshots, created_at
)
SELECT id, chat_id, expense_id, attachment_id, reading_id, service_log_ids, maintenance_snapshots, created_at
FROM telegram_intake_batches_v14;

INSERT INTO telegram_chat_state (
    chat_id, mode, draft_json, pending_file_path, pending_file_name, pending_content_type, pending_size_bytes,
    last_expense_id, last_attachment_id, last_intake_batch_id, updated_at
)
SELECT chat_id, mode, draft_json, pending_file_path, pending_file_name, pending_content_type, pending_size_bytes,
       last_expense_id, last_attachment_id, last_intake_batch_id, updated_at
FROM telegram_chat_state_v14;

INSERT INTO mcp_tokens (id, owner_id, name, digest, created_at, expires_at)
SELECT tokens.id, COALESCE(tokens.legacy_owner_id, users.telegram_id), tokens.name, tokens.digest,
       tokens.created_at, tokens.expires_at
FROM mcp_tokens_v14 AS tokens
LEFT JOIN users ON users.id = tokens.user_id;

-- Keep high-water marks even when the highest rows have been deleted.
INSERT INTO sqlite_sequence(name, seq)
SELECT substr(old.name, 1, length(old.name) - 4), old.seq
FROM sqlite_sequence AS old
WHERE substr(old.name, -4) = '_v14'
  AND NOT EXISTS (
      SELECT 1 FROM sqlite_sequence AS current
      WHERE current.name || '_v14' = old.name
  );
UPDATE sqlite_sequence
SET seq = max(seq, COALESCE((SELECT old.seq FROM sqlite_sequence AS old WHERE old.name = sqlite_sequence.name || '_v14'), seq))
WHERE substr(name, -4) <> '_v14';

-- Break the cycle between service logs and resolved issues in the copied tables.
DELETE FROM service_logs_v14;
DELETE FROM car_issues_v14;
DROP TABLE telegram_chat_state_v14;
DROP TABLE telegram_intake_batches_v14;
DROP TABLE attachments_v14;
DROP TABLE reminder_deliveries_v14;
DROP TABLE odometer_readings_v14;
DROP TABLE tire_changeovers_v14;
DROP TABLE tire_sets_v14;
DROP TABLE car_passport_items_v14;
DROP TABLE service_logs_v14;
DROP TABLE car_issues_v14;
DROP TABLE maintenance_items_v14;
DROP TABLE expenses_v14;
DROP TABLE expense_templates_v14;
DROP TABLE mcp_tokens_v14;
DROP TABLE cars_v14;
DROP TABLE users;

CREATE INDEX expenses_date_idx ON expenses(entry_date DESC, id DESC);
CREATE INDEX expenses_fuel_date_idx ON expenses(entry_date, id) WHERE category = 'fuel';
CREATE INDEX odometer_readings_latest_idx ON odometer_readings(recorded_date DESC, odometer_km DESC, id DESC);
CREATE INDEX service_logs_date_idx ON service_logs(done_date DESC, id DESC);
CREATE INDEX service_logs_maintenance_latest_idx
    ON service_logs(maintenance_item_id, done_date DESC, id DESC)
    WHERE maintenance_item_id IS NOT NULL;
CREATE INDEX attachments_expense_idx ON attachments(expense_id) WHERE expense_id IS NOT NULL;
CREATE INDEX attachments_service_log_idx ON attachments(service_log_id) WHERE service_log_id IS NOT NULL;
CREATE UNIQUE INDEX expense_templates_idempotency_key ON expense_templates(idempotency_key);
CREATE UNIQUE INDEX odometer_readings_mcp_request_key ON odometer_readings(mcp_request_key);
CREATE UNIQUE INDEX car_issues_mcp_request_key ON car_issues(mcp_request_key);
CREATE INDEX telegram_intake_batches_chat_idx ON telegram_intake_batches(chat_id, id DESC);
CREATE INDEX mcp_tokens_owner_idx ON mcp_tokens(owner_id, id DESC);

CREATE TEMP TABLE garage_migration_fk_check (violations INTEGER CHECK (violations = 0));
INSERT INTO garage_migration_fk_check SELECT COUNT(*) FROM pragma_foreign_key_check;
DROP TABLE garage_migration_fk_check;
