-- +goose Up
-- Squashed baseline schema for Check-in (equivalent to migrations 00001..00110).

CREATE TABLE sessions (
    token TEXT PRIMARY KEY,
    data BLOB NOT NULL,
    expiry REAL NOT NULL
);

CREATE INDEX sessions_expiry_idx ON sessions(expiry);

CREATE TABLE telegram_processed_messages (
    chat_id INTEGER NOT NULL,
    message_id INTEGER NOT NULL,
    PRIMARY KEY (chat_id, message_id)
) WITHOUT ROWID;

CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    telegram_id INTEGER UNIQUE CHECK (telegram_id > 0),
    display_name TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
, notify_due_soon INTEGER NOT NULL DEFAULT 1 CHECK (notify_due_soon IN (0, 1)), notify_overdue INTEGER NOT NULL DEFAULT 1 CHECK (notify_overdue IN (0, 1)), notify_monthly_report INTEGER NOT NULL DEFAULT 1 CHECK (notify_monthly_report IN (0, 1)), channel_member INTEGER NOT NULL DEFAULT 0 CHECK (channel_member IN (0, 1)), channel_checked_at TEXT, whitelisted INTEGER NOT NULL DEFAULT 0 CHECK (whitelisted IN (0, 1)), whitelist_note TEXT NOT NULL DEFAULT '', notify_missed_fuel INTEGER NOT NULL DEFAULT 1 CHECK (notify_missed_fuel IN (0, 1)), history_guest_at TEXT, has_joined_channel INTEGER NOT NULL DEFAULT 0
    CHECK (has_joined_channel IN (0, 1)), interface_tour_version TEXT NOT NULL DEFAULT '', session_epoch INTEGER NOT NULL DEFAULT 0, city_code TEXT, notify_weather INTEGER NOT NULL DEFAULT 0 CHECK (notify_weather IN (0, 1)), notify_weekly_digest INTEGER NOT NULL DEFAULT 1 CHECK (notify_weekly_digest IN (0, 1)), notify_ai_insights INTEGER NOT NULL DEFAULT 0 CHECK (notify_ai_insights IN (0, 1)));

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
    created_at TEXT NOT NULL, onboarding_state TEXT, body_code TEXT NOT NULL DEFAULT '', cover_catalog_id TEXT NOT NULL DEFAULT '_default__neutral-studio', cover_source TEXT NOT NULL DEFAULT 'default' CHECK (cover_source IN ('catalog', 'custom', 'default')), cover_pinned INTEGER NOT NULL DEFAULT 0 CHECK (cover_pinned IN (0, 1)), passport_engine TEXT NOT NULL DEFAULT '', passport_engine_number TEXT NOT NULL DEFAULT '', passport_trim TEXT NOT NULL DEFAULT '', passport_color TEXT NOT NULL DEFAULT '', passport_production_date TEXT NOT NULL DEFAULT '', passport_country TEXT NOT NULL DEFAULT '', ownership_purchase_date TEXT NOT NULL DEFAULT '', ownership_purchase_price_kopecks INTEGER CHECK (ownership_purchase_price_kopecks IS NULL OR ownership_purchase_price_kopecks > 0), ownership_initial_odometer_km INTEGER CHECK (ownership_initial_odometer_km IS NULL OR (ownership_initial_odometer_km BETWEEN 0 AND 9999999)), ownership_received_date TEXT NOT NULL DEFAULT '', studio_lights_json TEXT, currency TEXT NOT NULL DEFAULT 'RUB',
    UNIQUE (user_id, id)
);

CREATE TABLE expenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    entry_date TEXT NOT NULL,
    amount_kopecks INTEGER NOT NULL CHECK (amount_kopecks > 0),
    liters_ml INTEGER CHECK (liters_ml > 0),
    odometer_km INTEGER CHECK (odometer_km > 0),
    is_full_tank INTEGER NOT NULL DEFAULT 1 CHECK (is_full_tank IN (0, 1)),
    missed_previous INTEGER NOT NULL DEFAULT 0 CHECK (missed_previous IN (0, 1)),
    comment TEXT NOT NULL DEFAULT '',
    idempotency_key TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL, service_zones TEXT NOT NULL DEFAULT '[]' CHECK (json_type(service_zones) = 'array'), created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, category TEXT NOT NULL DEFAULT 'other' CHECK (category IN ('fuel','service','wash','parking','insurance','tires','other')), tank_status TEXT NOT NULL DEFAULT 'full' CHECK (tank_status IN ('full','partial','unknown')), subcategory TEXT NOT NULL DEFAULT '', date_precision TEXT NOT NULL DEFAULT 'day' CHECK (date_precision IN ('day','month')), line_items TEXT NOT NULL DEFAULT '[]' CHECK (json_type(line_items) = 'array'), refund_of_expense_id INTEGER REFERENCES expenses(id) ON DELETE NO ACTION, refund_reason TEXT NOT NULL DEFAULT '', external_transaction_id TEXT, source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN (
    'manual','qr','photo','voice','sber','tbank','alfa','notice','bank','vtb','ozon','yandex_pay','raiffeisen'
)), ledger_currency TEXT NOT NULL DEFAULT 'RUB', exchange_json TEXT,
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
    expected_amount_kopecks INTEGER CHECK (expected_amount_kopecks BETWEEN 0 AND 10000000000), service_zones TEXT NOT NULL DEFAULT '[]' CHECK (json_type(service_zones) = 'array'), created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    UNIQUE (car_id, id)
);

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
    mcp_request_key TEXT, inspection_item_key TEXT, service_zones TEXT NOT NULL DEFAULT '[]' CHECK (json_type(service_zones) = 'array'), created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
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
    updated_at TEXT NOT NULL, service_zones TEXT NOT NULL DEFAULT '[]' CHECK (json_type(service_zones) = 'array'), created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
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
    mcp_request_key TEXT, created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, idempotency_key TEXT,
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
    created_at TEXT NOT NULL, created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, deleted_at TEXT, deleted_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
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
    idempotency_key TEXT, created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, recurrence_kind TEXT NOT NULL DEFAULT '' CHECK (recurrence_kind IN ('', 'monthly', 'quarterly', 'yearly')), recurrence_day INTEGER CHECK (recurrence_day BETWEEN 1 AND 31), recurrence_month INTEGER CHECK (recurrence_month BETWEEN 1 AND 12), next_due_date TEXT, last_confirmed_date TEXT, last_processed_due_date TEXT, last_reminded_date TEXT,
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
    storage_location TEXT NOT NULL DEFAULT '', lifespan_km INTEGER CHECK (lifespan_km BETWEEN 1 AND 9999999), purchase_expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL
    CHECK (purchase_expense_id IS NULL OR (purchase_date IS NOT NULL AND lifespan_km IS NOT NULL)),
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
    created_at TEXT NOT NULL, additional_expense_ids TEXT NOT NULL DEFAULT '[]', confirmed_visit INTEGER NOT NULL DEFAULT 0 CHECK (confirmed_visit IN (0, 1)),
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
    draft_json TEXT NOT NULL DEFAULT '{}',
    pending_file_path TEXT,
    pending_file_name TEXT,
    pending_content_type TEXT,
    pending_size_bytes INTEGER,
    last_expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
    last_attachment_id INTEGER REFERENCES attachments(id) ON DELETE SET NULL,
    last_intake_batch_id INTEGER REFERENCES telegram_intake_batches(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'idle'
    CHECK (mode IN ('idle', 'clarify_expense', 'pending_photo', 'confirm_template', 'symptom')),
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
    expires_at INTEGER NOT NULL, last_used_at INTEGER, access_expires_at INTEGER, oauth_client TEXT, refresh_digest BLOB, scopes INTEGER NOT NULL DEFAULT 1 CHECK (scopes BETWEEN 1 AND 4095),
    CHECK ((user_id IS NULL) <> (legacy_owner_id IS NULL))
);

-- +goose StatementBegin
CREATE TRIGGER cars_seed_tire_sets
AFTER INSERT ON cars
BEGIN
    INSERT INTO tire_sets (car_id, season) VALUES (NEW.id, 'summer'), (NEW.id, 'winter');
END;
-- +goose StatementEnd

CREATE INDEX cars_active_idx ON cars(user_id, id) WHERE archived_at IS NULL;

CREATE INDEX expenses_date_idx ON expenses(car_id, entry_date DESC, id DESC);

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

CREATE TABLE monthly_report_deliveries (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    report_month TEXT NOT NULL,
    claimed_at INTEGER NOT NULL,
    telegram_message_id INTEGER,
    PRIMARY KEY (car_id, report_month)
);

CREATE TABLE scheduled_reminders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    remind_on TEXT NOT NULL,
    created_at TEXT NOT NULL,
    sent_at TEXT
, created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, weather_follow_up INTEGER NOT NULL DEFAULT 0 CHECK (weather_follow_up IN (0, 1)));

CREATE INDEX scheduled_reminders_pending ON scheduled_reminders(car_id, remind_on) WHERE sent_at IS NULL;

CREATE TABLE reminder_snoozes (
    car_id INTEGER NOT NULL,
    maintenance_item_id INTEGER NOT NULL,
    item_updated_at TEXT NOT NULL,
    remind_on TEXT NOT NULL, created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    PRIMARY KEY (car_id, maintenance_item_id),
    FOREIGN KEY (car_id, maintenance_item_id) REFERENCES maintenance_items(car_id, id) ON DELETE CASCADE
);

CREATE TABLE reminder_checks (
    car_id INTEGER PRIMARY KEY REFERENCES cars(id) ON DELETE CASCADE,
    lease TEXT,
    lease_until INTEGER NOT NULL DEFAULT 0,
    mileage_prompt_for TEXT
);

CREATE TABLE mcp_action_receipts (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    request_key TEXT NOT NULL,
    request_digest BLOB NOT NULL,
    result_id INTEGER NOT NULL, actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL, applied_at TEXT, operation TEXT, result_key TEXT,
    PRIMARY KEY (car_id, request_key)
) WITHOUT ROWID;

CREATE TABLE inspection_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    checklist TEXT NOT NULL CHECK (json_valid(checklist)),
    idempotency_key TEXT NOT NULL,
    UNIQUE (car_id, idempotency_key)
);

CREATE TABLE inspections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    source_template_id INTEGER NOT NULL,
    inspection_date TEXT NOT NULL,
    odometer_km INTEGER CHECK (odometer_km > 0),
    report TEXT NOT NULL CHECK (json_valid(report)),
    idempotency_key TEXT NOT NULL,
    UNIQUE (car_id, idempotency_key)
);

CREATE INDEX inspections_history ON inspections(car_id, id DESC);

CREATE UNIQUE INDEX car_issues_open_inspection_item ON car_issues(car_id, inspection_item_key)
    WHERE inspection_item_key IS NOT NULL AND status = 'open';

CREATE TABLE automation_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    car_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    digest BLOB NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL, scope TEXT NOT NULL DEFAULT 'fuel' CHECK (scope IN ('fuel', 'odometer', 'watch')),
    FOREIGN KEY (user_id, car_id) REFERENCES cars(user_id, id) ON DELETE CASCADE
);

CREATE INDEX automation_tokens_car_idx ON automation_tokens(user_id, car_id, id DESC);

CREATE TABLE warranties (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    expense_id INTEGER,
    service_log_id INTEGER,
    title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
    start_date TEXT NOT NULL,
    months INTEGER NOT NULL CHECK (months BETWEEN 1 AND 120),
    start_km INTEGER CHECK (start_km BETWEEN 0 AND 9999999),
    distance_km INTEGER CHECK (distance_km BETWEEN 1 AND 1000000),
    notified_at TEXT,
    PRIMARY KEY (car_id, id),
    CHECK ((expense_id IS NULL) <> (service_log_id IS NULL)),
    CHECK ((start_km IS NULL) = (distance_km IS NULL)),
    FOREIGN KEY (car_id, expense_id) REFERENCES expenses(car_id, id) ON DELETE CASCADE,
    FOREIGN KEY (car_id, service_log_id) REFERENCES service_logs(car_id, id) ON DELETE CASCADE
);

CREATE TABLE car_market_watches (
    car_id INTEGER PRIMARY KEY REFERENCES cars(id) ON DELETE CASCADE,
    model_id TEXT NOT NULL,
    make TEXT NOT NULL,
    model_name TEXT NOT NULL,
    year INTEGER NOT NULL,
    months TEXT NOT NULL CHECK (json_valid(months) AND json_array_length(months) > 0),
    updated_at_ns INTEGER NOT NULL
);

CREATE TABLE receipt_expense_batches (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    request_key TEXT NOT NULL,
    request_digest BLOB NOT NULL,
    expense_ids TEXT NOT NULL,
    PRIMARY KEY (car_id, request_key)
) WITHOUT ROWID;

CREATE TABLE supplies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    location TEXT NOT NULL CHECK (location IN ('garage', 'trunk')),
    unit TEXT NOT NULL CHECK (unit IN ('pcs', 'ml')),
    quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 9999999),
    purchase_date TEXT NOT NULL,
    expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
    idempotency_key TEXT NOT NULL,
    UNIQUE (car_id, id),
    UNIQUE (car_id, expense_id),
    UNIQUE (car_id, idempotency_key),
    FOREIGN KEY (car_id, expense_id) REFERENCES expenses(car_id, id)
);

CREATE TABLE supply_uses (
    id INTEGER PRIMARY KEY,
    car_id INTEGER NOT NULL,
    service_log_id INTEGER NOT NULL,
    supply_id INTEGER NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 9999999),
    UNIQUE (car_id, service_log_id, supply_id),
    FOREIGN KEY (car_id, service_log_id) REFERENCES service_logs(car_id, id) ON DELETE CASCADE,
    FOREIGN KEY (car_id, supply_id) REFERENCES supplies(car_id, id) ON DELETE CASCADE
);

CREATE INDEX supply_uses_supply_idx ON supply_uses(car_id, supply_id);

CREATE VIEW supply_balances AS
SELECT s.*, s.quantity - COALESCE((
    SELECT SUM(u.quantity) FROM supply_uses u WHERE u.car_id = s.car_id AND u.supply_id = s.id
), 0) AS remaining
FROM supplies s;

CREATE TABLE bank_imports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    request_key TEXT NOT NULL,
    request_digest BLOB NOT NULL,
    created_at TEXT NOT NULL,
    imported INTEGER NOT NULL DEFAULT 0,
    linked INTEGER NOT NULL DEFAULT 0,
    skipped INTEGER NOT NULL DEFAULT 0,
    undone INTEGER NOT NULL DEFAULT 0 CHECK (undone IN (0, 1)),
    UNIQUE (car_id, id),
    UNIQUE (car_id, request_key)
);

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
    pass_id INTEGER, revision TEXT
    CHECK (revision IS NULL OR (state = 'booked' AND json_valid(revision))), agreement TEXT
    CHECK (agreement IS NULL OR json_valid(agreement)),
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

CREATE TABLE pilot_recipients (
    partner_id TEXT PRIMARY KEY,
    telegram_id INTEGER NOT NULL,
    kind TEXT NOT NULL
, accepting INTEGER NOT NULL DEFAULT 0 CHECK (accepting IN (0,1)), last_command INTEGER NOT NULL DEFAULT 0, bot_id INTEGER NOT NULL DEFAULT 0);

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

CREATE TABLE product_analytics_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    started_at TEXT NOT NULL
, retention_started_at TEXT NOT NULL DEFAULT '');

CREATE TABLE installed_parts (
    car_id INTEGER NOT NULL,
    id TEXT NOT NULL,
    service_log_id INTEGER NOT NULL,
    zone TEXT NOT NULL CHECK (zone IN ('engine', 'transmission', 'front', 'rear', 'brakes', 'wheels', 'body', 'electrical')),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    name_key TEXT NOT NULL,
    sku TEXT NOT NULL CHECK (length(sku) BETWEEN 1 AND 80),
    amount_kopecks INTEGER CHECK (amount_kopecks BETWEEN 1 AND 10000000000),
    purchase_url TEXT NOT NULL DEFAULT '' CHECK (length(purchase_url) <= 2048), manufacturer TEXT NOT NULL DEFAULT '' CHECK (length(manufacturer) <= 80), side TEXT NOT NULL DEFAULT '' CHECK (side IN ('', 'left', 'right')), axle TEXT NOT NULL DEFAULT '' CHECK (axle IN ('', 'front', 'rear')),
    PRIMARY KEY (car_id, id),
    UNIQUE (car_id, service_log_id, zone, name_key),
    FOREIGN KEY (car_id, service_log_id) REFERENCES service_logs(car_id, id) ON DELETE CASCADE
);

CREATE TABLE bmw_club_consent (
    car_id INTEGER PRIMARY KEY REFERENCES cars(id) ON DELETE CASCADE,
    variant TEXT NOT NULL,
    city TEXT NOT NULL DEFAULT '',
    consented_at TEXT NOT NULL
, issue_mileage_consented_at TEXT);

CREATE INDEX bmw_club_cohort ON bmw_club_consent(variant);

-- +goose StatementBegin
CREATE TRIGGER bmw_club_reset AFTER UPDATE OF archived_at, user_id, vin, name, spec ON cars
WHEN NEW.archived_at IS NOT NULL OR OLD.user_id <> NEW.user_id
     OR OLD.vin <> NEW.vin OR OLD.name <> NEW.name OR OLD.spec <> NEW.spec
BEGIN
    DELETE FROM bmw_club_consent WHERE car_id = NEW.id;
END;
-- +goose StatementEnd

CREATE TABLE missed_fuel_reminders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    car_id INTEGER NOT NULL,
    claimed_at INTEGER NOT NULL,
    telegram_message_id INTEGER,
    entry_date TEXT NOT NULL,
    amount_kopecks INTEGER NOT NULL CHECK (amount_kopecks > 0),
    -- Keep the decision even if the user deletes either expense later.
    last_fuel_id INTEGER NOT NULL,
    last_fuel_updated_at TEXT NOT NULL,
    saved_expense_id INTEGER,
    dismissed_until INTEGER,
    CHECK (saved_expense_id IS NULL OR dismissed_until IS NULL),
    FOREIGN KEY (user_id, car_id) REFERENCES cars(user_id, id) ON DELETE CASCADE
);

CREATE INDEX missed_fuel_user_time ON missed_fuel_reminders(user_id, claimed_at);

CREATE INDEX missed_fuel_car ON missed_fuel_reminders(car_id, id);

CREATE TABLE bank_months (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    month TEXT NOT NULL,
    revision INTEGER NOT NULL,
    batch_id INTEGER UNIQUE,
    PRIMARY KEY (car_id, month),
    FOREIGN KEY (car_id, batch_id) REFERENCES bank_imports(car_id, id) ON DELETE CASCADE
);

-- +goose StatementBegin
CREATE TRIGGER bank_month_expense_insert AFTER INSERT ON expenses
BEGIN
    INSERT INTO bank_months(car_id, month, revision)
    VALUES (NEW.car_id, substr(NEW.entry_date, 1, 7), 1)
    ON CONFLICT(car_id, month) DO UPDATE SET revision = revision + 1, batch_id = NULL;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER bank_month_expense_delete AFTER DELETE ON expenses
WHEN EXISTS (SELECT 1 FROM cars WHERE id = OLD.car_id)
BEGIN
    INSERT INTO bank_months(car_id, month, revision)
    VALUES (OLD.car_id, substr(OLD.entry_date, 1, 7), 1)
    ON CONFLICT(car_id, month) DO UPDATE SET revision = revision + 1, batch_id = NULL;
END;
-- +goose StatementEnd

CREATE UNIQUE INDEX tire_sets_purchase ON tire_sets(purchase_expense_id) WHERE purchase_expense_id IS NOT NULL;

-- +goose StatementBegin
CREATE TRIGGER tire_purchase_removed AFTER UPDATE OF purchase_expense_id ON tire_sets
WHEN NEW.purchase_expense_id IS NULL AND NEW.lifespan_km IS NOT NULL
BEGIN
    UPDATE tire_sets SET lifespan_km = NULL WHERE car_id = NEW.car_id AND season = NEW.season;
END;
-- +goose StatementEnd

CREATE TABLE dossier_shares (
    car_id INTEGER PRIMARY KEY REFERENCES cars(id) ON DELETE CASCADE,
    token TEXT NOT NULL UNIQUE CHECK (length(token) = 43),
    created_at TEXT NOT NULL
);

-- +goose StatementBegin
CREATE TRIGGER cars_revoke_dossier
AFTER UPDATE OF archived_at ON cars WHEN NEW.archived_at IS NOT NULL
BEGIN
    DELETE FROM dossier_shares WHERE car_id = NEW.id;
END;
-- +goose StatementEnd

CREATE TABLE history_transfers (
    car_id INTEGER PRIMARY KEY REFERENCES cars(id) ON DELETE CASCADE,
    digest BLOB UNIQUE,
    expires_at INTEGER,
    accepted_at TEXT,
    CHECK ((accepted_at IS NULL AND digest IS NOT NULL AND length(digest) = 32 AND expires_at IS NOT NULL)
        OR (accepted_at IS NOT NULL AND digest IS NULL AND expires_at IS NULL))
);

-- +goose StatementBegin
CREATE TRIGGER cars_revoke_history_transfer
AFTER UPDATE OF archived_at ON cars WHEN NEW.archived_at IS NOT NULL
BEGIN
    DELETE FROM history_transfers WHERE car_id = NEW.id AND accepted_at IS NULL;
END;
-- +goose StatementEnd

CREATE TABLE agreed_estimates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 20000),
    maintenance_item_id INTEGER REFERENCES maintenance_items(id) ON DELETE SET NULL,
    issue_id INTEGER REFERENCES car_issues(id) ON DELETE SET NULL,
    created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    request_key TEXT NOT NULL,
    request_hash BLOB NOT NULL,
    CHECK (maintenance_item_id IS NULL OR issue_id IS NULL),
    UNIQUE (car_id, id),
    UNIQUE (car_id, request_key),
    FOREIGN KEY (car_id, maintenance_item_id) REFERENCES maintenance_items(car_id, id),
    FOREIGN KEY (car_id, issue_id) REFERENCES car_issues(car_id, id)
);

CREATE TABLE service_log_payments (
    car_id INTEGER NOT NULL,
    service_log_id INTEGER NOT NULL,
    expense_id INTEGER NOT NULL,
    PRIMARY KEY (car_id, service_log_id),
    FOREIGN KEY (car_id, service_log_id) REFERENCES service_logs(car_id, id) ON DELETE CASCADE,
    FOREIGN KEY (car_id, expense_id) REFERENCES expenses(car_id, id) ON DELETE CASCADE
);

CREATE INDEX service_log_payments_expense_idx ON service_log_payments(car_id, expense_id);

CREATE TABLE work_orders (
    car_id INTEGER NOT NULL,
    expense_id INTEGER NOT NULL,
    estimate_id INTEGER REFERENCES agreed_estimates(id) ON DELETE SET NULL,
    text TEXT NOT NULL CHECK (length(text) <= 20000),
    created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    request_key TEXT NOT NULL,
    request_hash BLOB NOT NULL,
    log_ids TEXT NOT NULL CHECK (json_type(log_ids) = 'array'),
    PRIMARY KEY (car_id, expense_id),
    UNIQUE (car_id, estimate_id),
    UNIQUE (car_id, request_key),
    FOREIGN KEY (car_id, expense_id) REFERENCES expenses(car_id, id) ON DELETE CASCADE,
    FOREIGN KEY (car_id, estimate_id) REFERENCES agreed_estimates(car_id, id)
);

CREATE TABLE car_members (
    owner_user_id INTEGER NOT NULL,
    car_id INTEGER NOT NULL,
    member_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'editor' CHECK (role = 'editor'),
    created_at TEXT NOT NULL,
    revoked_at TEXT,
    PRIMARY KEY (owner_user_id, member_user_id, car_id),
    FOREIGN KEY (owner_user_id, car_id) REFERENCES cars(user_id, id) ON DELETE CASCADE,
    CHECK (owner_user_id != member_user_id)
);

CREATE INDEX car_members_active_member ON car_members(member_user_id, car_id) WHERE revoked_at IS NULL;

-- +goose StatementBegin
CREATE TRIGGER family_menu_insert AFTER INSERT ON car_members
BEGIN
    UPDATE telegram_chat_state SET menu_configured_at = NULL
    WHERE chat_id = (SELECT telegram_id FROM users WHERE id = NEW.member_user_id);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER family_menu_update AFTER UPDATE OF revoked_at ON car_members
BEGIN
    UPDATE telegram_chat_state SET menu_configured_at = NULL
    WHERE chat_id = (SELECT telegram_id FROM users WHERE id = NEW.member_user_id);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER family_menu_archive AFTER UPDATE OF archived_at ON cars
WHEN (OLD.archived_at IS NULL) <> (NEW.archived_at IS NULL)
BEGIN
    UPDATE telegram_chat_state SET menu_configured_at = NULL
    WHERE chat_id IN (
        SELECT telegram_id FROM users WHERE id = NEW.user_id
        UNION ALL
        SELECT u.telegram_id FROM car_members m JOIN users u ON u.id = m.member_user_id
        WHERE m.owner_user_id = NEW.user_id AND m.car_id = NEW.id AND m.revoked_at IS NULL
    );
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER family_menu_new_car AFTER INSERT ON cars WHEN NEW.archived_at IS NULL
BEGIN
    UPDATE telegram_chat_state SET menu_configured_at = NULL
    WHERE chat_id = (SELECT telegram_id FROM users WHERE id = NEW.user_id);
END;
-- +goose StatementEnd

CREATE VIEW garage_members AS
SELECT owner_user_id, member_user_id, role, created_at, revoked_at FROM car_members WHERE 0;

CREATE TABLE garage_member_invites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    car_id INTEGER,
    code TEXT NOT NULL UNIQUE,
    request_key TEXT NOT NULL,
    redeemed_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL,
    redeemed_at TEXT,
    revoked_at TEXT,
    FOREIGN KEY (owner_user_id, car_id) REFERENCES cars(user_id, id) ON DELETE CASCADE,
    UNIQUE (owner_user_id, car_id, request_key),
    CHECK ((redeemed_by IS NULL) = (redeemed_at IS NULL)),
    CHECK (car_id IS NOT NULL OR redeemed_at IS NOT NULL OR revoked_at IS NOT NULL)
);

-- +goose StatementBegin
CREATE TRIGGER cars_revoke_family_invites
AFTER UPDATE OF archived_at ON cars WHEN NEW.archived_at IS NOT NULL
BEGIN
    UPDATE garage_member_invites SET revoked_at = NEW.archived_at
    WHERE owner_user_id = NEW.user_id AND car_id = NEW.id AND redeemed_at IS NULL AND revoked_at IS NULL;
END;
-- +goose StatementEnd

CREATE TABLE club_votes (
    poll_id TEXT NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    option_id TEXT NOT NULL,
    PRIMARY KEY (poll_id, user_id)
);

CREATE INDEX club_votes_totals ON club_votes(poll_id, option_id);

CREATE TABLE retrofit_projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
    title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
    status TEXT NOT NULL CHECK (status IN ('planned', 'in_progress', 'completed')),
    budget_kopecks INTEGER CHECK (budget_kopecks BETWEEN 1 AND 10000000000),
    notes TEXT NOT NULL CHECK (length(notes) <= 2000),
    items TEXT NOT NULL CHECK (json_type(items) = 'array' AND json_array_length(items) <= 50),
    UNIQUE (car_id, id)
);

CREATE TABLE retrofit_project_expenses (
    car_id INTEGER NOT NULL,
    project_id INTEGER NOT NULL,
    expense_id INTEGER NOT NULL,
    PRIMARY KEY (car_id, expense_id),
    FOREIGN KEY (car_id, project_id) REFERENCES retrofit_projects(car_id, id) ON DELETE CASCADE,
    FOREIGN KEY (car_id, expense_id) REFERENCES expenses(car_id, id) ON DELETE CASCADE
);

CREATE INDEX retrofit_project_expenses_project ON retrofit_project_expenses(car_id, project_id);

-- +goose StatementBegin
CREATE TRIGGER retrofit_expense_removed BEFORE DELETE ON expenses
BEGIN
    UPDATE retrofit_projects SET version = version + 1
    WHERE car_id = OLD.car_id AND id = (
        SELECT project_id FROM retrofit_project_expenses WHERE car_id = OLD.car_id AND expense_id = OLD.id
    );
END;
-- +goose StatementEnd

CREATE TABLE work_order_prices (
    car_id INTEGER NOT NULL,
    service_log_id INTEGER NOT NULL,
    operation TEXT NOT NULL,
    labor_kopecks INTEGER NOT NULL CHECK (labor_kopecks > 0),
    materials_kopecks INTEGER NOT NULL CHECK (materials_kopecks >= 0),
    shared_car_id INTEGER REFERENCES bmw_club_consent(car_id) ON DELETE SET NULL,
    PRIMARY KEY (car_id, service_log_id),
    CHECK (shared_car_id IS NULL OR shared_car_id = car_id),
    FOREIGN KEY (car_id, service_log_id)
        REFERENCES service_log_payments(car_id, service_log_id) ON DELETE CASCADE
);

CREATE INDEX work_order_prices_shared_idx ON work_order_prices(shared_car_id) WHERE shared_car_id IS NOT NULL;

-- +goose StatementBegin
CREATE TRIGGER work_order_prices_revoke_car AFTER UPDATE OF variant, city ON bmw_club_consent
WHEN OLD.variant <> NEW.variant OR OLD.city <> NEW.city
BEGIN
    UPDATE work_order_prices SET shared_car_id = NULL WHERE shared_car_id = NEW.car_id;
END;
-- +goose StatementEnd

CREATE TABLE trips (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
    budget_kopecks INTEGER CHECK (budget_kopecks BETWEEN 1 AND 10000000000),
    started_at TEXT NOT NULL,
    finished_at TEXT,
    start_odometer_km INTEGER NOT NULL CHECK (start_odometer_km BETWEEN 1 AND 9999999),
    end_odometer_km INTEGER CHECK (end_odometer_km BETWEEN start_odometer_km AND 9999999),
    start_expense_seq INTEGER NOT NULL,
    end_expense_seq INTEGER CHECK (end_expense_seq >= start_expense_seq),
    created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    request_key TEXT NOT NULL, split_json TEXT NOT NULL DEFAULT '{"participants":[],"payments":[]}',
    UNIQUE (car_id, request_key),
    CHECK ((finished_at IS NULL) = (end_odometer_km IS NULL)),
    CHECK ((finished_at IS NULL) = (end_expense_seq IS NULL))
);

CREATE UNIQUE INDEX trips_active_idx ON trips(car_id) WHERE finished_at IS NULL;

CREATE INDEX trips_history_idx ON trips(car_id, id DESC);

CREATE TABLE club_service_reviews (
    service_id TEXT NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    stars INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
    highlight TEXT NOT NULL CHECK (highlight IN ('', 'solved', 'unresolved', 'on_time', 'late', 'as_quoted', 'over_budget')),
    PRIMARY KEY (service_id, user_id)
);

-- +goose StatementBegin
CREATE TRIGGER club_reset_issue_mileage AFTER UPDATE OF variant, city ON bmw_club_consent
WHEN OLD.variant <> NEW.variant OR OLD.city <> NEW.city
BEGIN
    UPDATE bmw_club_consent SET issue_mileage_consented_at = NULL WHERE car_id = NEW.car_id;
END;
-- +goose StatementEnd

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
    saved_at TEXT NOT NULL, amount_kopecks INTEGER CHECK (amount_kopecks BETWEEN 1 AND 10000000000), tier TEXT NOT NULL DEFAULT '' CHECK (tier IN ('', 'oem', 'brand', 'analog')),
    PRIMARY KEY (car_id, id),
    UNIQUE (car_id, zone, name_key, manufacturer, sku)
);

CREATE TABLE pilot_declines (
    request_id INTEGER NOT NULL REFERENCES pilot_requests(id) ON DELETE CASCADE,
    partner_id TEXT NOT NULL,
    PRIMARY KEY (request_id, partner_id)
);

CREATE TABLE pilot_additional_payments (
    car_id INTEGER NOT NULL,
    service_log_id INTEGER NOT NULL,
    expense_id INTEGER NOT NULL,
    PRIMARY KEY (car_id, expense_id),
    FOREIGN KEY (car_id, service_log_id) REFERENCES service_logs(car_id, id) ON DELETE CASCADE,
    FOREIGN KEY (car_id, expense_id) REFERENCES expenses(car_id, id) ON DELETE CASCADE
);

CREATE INDEX pilot_additional_payments_log ON pilot_additional_payments(car_id, service_log_id);

CREATE VIEW service_payment_links AS
    SELECT car_id, service_log_id, expense_id FROM service_log_payments
    UNION ALL
    SELECT car_id, service_log_id, expense_id FROM pilot_additional_payments;

-- +goose StatementBegin
CREATE TRIGGER pilot_promote_payment AFTER DELETE ON service_log_payments
WHEN EXISTS (SELECT 1 FROM pilot_additional_payments WHERE car_id=OLD.car_id AND service_log_id=OLD.service_log_id)
 AND EXISTS (SELECT 1 FROM service_logs WHERE car_id=OLD.car_id AND id=OLD.service_log_id)
BEGIN
    INSERT INTO service_log_payments(car_id, service_log_id, expense_id)
        SELECT car_id, service_log_id, expense_id FROM pilot_additional_payments
        WHERE car_id=OLD.car_id AND service_log_id=OLD.service_log_id ORDER BY expense_id LIMIT 1;
    DELETE FROM pilot_additional_payments WHERE car_id=OLD.car_id AND expense_id=(
        SELECT expense_id FROM service_log_payments WHERE car_id=OLD.car_id AND service_log_id=OLD.service_log_id
    );
END;
-- +goose StatementEnd

CREATE TABLE csv_imports (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    preview_token TEXT NOT NULL,
    request_digest BLOB NOT NULL,
    imported INTEGER NOT NULL,
    skipped INTEGER NOT NULL,
    invalid INTEGER NOT NULL,
    total_kopecks INTEGER NOT NULL,
    last_month TEXT NOT NULL,
    PRIMARY KEY (car_id, preview_token)
);

CREATE TABLE error_issues (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    fingerprint TEXT NOT NULL UNIQUE,
    source TEXT NOT NULL,
    level TEXT NOT NULL,
    title TEXT NOT NULL,
    sample_message TEXT NOT NULL,
    sample_stack TEXT NOT NULL DEFAULT '',
    sample_route TEXT NOT NULL DEFAULT '',
    sample_meta_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'ignored')),
    occurrences INTEGER NOT NULL DEFAULT 1,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    last_alerted_at TEXT
);

CREATE INDEX idx_error_issues_status_last_seen
    ON error_issues (status, last_seen_at DESC);

-- +goose StatementBegin
CREATE TRIGGER subscription_menu_update AFTER UPDATE OF channel_member, whitelisted ON users
WHEN NEW.channel_member <> OLD.channel_member OR NEW.whitelisted <> OLD.whitelisted
BEGIN
    UPDATE telegram_chat_state SET menu_configured_at = NULL WHERE chat_id = NEW.telegram_id;
END;
-- +goose StatementEnd

CREATE TABLE privacy_consents (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    version TEXT NOT NULL,
    accepted_at TEXT NOT NULL,
    PRIMARY KEY (user_id, version)
) WITHOUT ROWID;

CREATE UNIQUE INDEX mcp_refresh_idx ON mcp_tokens(refresh_digest) WHERE refresh_digest IS NOT NULL;

CREATE TABLE mcp_oauth_codes (
    digest BLOB PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id TEXT NOT NULL,
    challenge TEXT NOT NULL,
    expires_at INTEGER NOT NULL
, token_id INTEGER REFERENCES mcp_tokens(id) ON DELETE CASCADE, scopes INTEGER NOT NULL DEFAULT 2 CHECK (scopes BETWEEN 1 AND 4095)) WITHOUT ROWID;

CREATE TABLE mcp_used_refresh (
    digest BLOB PRIMARY KEY,
    token_id INTEGER NOT NULL REFERENCES mcp_tokens(id) ON DELETE CASCADE
) WITHOUT ROWID;

CREATE INDEX mcp_used_refresh_token ON mcp_used_refresh(token_id);

CREATE TABLE mcp_cover_uploads (
    digest BLOB PRIMARY KEY,
    token_id INTEGER NOT NULL REFERENCES mcp_tokens(id) ON DELETE CASCADE,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    file_hash BLOB NOT NULL,
    request_key TEXT NOT NULL,
    previous_path TEXT,
    expires_at INTEGER NOT NULL,
    UNIQUE (token_id, car_id)
) WITHOUT ROWID;

CREATE TABLE mcp_user_action_receipts (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    request_key TEXT NOT NULL,
    request_digest BLOB NOT NULL,
    result_id INTEGER NOT NULL,
    PRIMARY KEY (user_id, request_key)
) WITHOUT ROWID;

CREATE TABLE watch_submissions (
    token_id INTEGER NOT NULL REFERENCES automation_tokens(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL,
    car_id INTEGER NOT NULL,
    idempotency_key TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'saved', 'cancelled')),
    open INTEGER NOT NULL CHECK (open IN (0, 1)),
    kind TEXT NOT NULL CHECK (kind IN ('expense', 'fuel', 'odometer', 'symptom')),
    payload_hash BLOB NOT NULL,
    payload_json TEXT NOT NULL,
    summary TEXT NOT NULL,
    record_id INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (token_id, idempotency_key),
    FOREIGN KEY (user_id, car_id) REFERENCES cars(user_id, id) ON DELETE CASCADE,
    CHECK (
        (status = 'pending' AND open = 1 AND record_id IS NULL AND payload_json <> '' AND summary <> '' AND length(payload_hash) = 32) OR
        (status = 'saved' AND record_id IS NOT NULL AND payload_json = '' AND length(payload_hash) = 32 AND (open = 1 OR summary = '')) OR
        (status = 'cancelled' AND open = 0 AND record_id IS NULL AND payload_json = '' AND summary = '' AND length(payload_hash) = 0)
    )
) WITHOUT ROWID;

CREATE UNIQUE INDEX watch_submissions_open_token_idx ON watch_submissions(token_id) WHERE open = 1;

CREATE INDEX watch_submissions_car_idx ON watch_submissions(user_id, car_id);

CREATE TABLE retention_events (
    event_key TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    car_id INTEGER,
    event TEXT NOT NULL,
    surface TEXT NOT NULL CHECK (surface IN ('web', 'miniapp', 'telegram', 'mcp', 'automation', 'unknown')),
    occurred_at TEXT NOT NULL,
    flow_key TEXT,
    target TEXT,
    notification_kind TEXT,
    notification_key TEXT,
    message_key TEXT
) WITHOUT ROWID;

CREATE INDEX retention_events_user_time ON retention_events(user_id, occurred_at, event);

CREATE INDEX retention_events_event_time ON retention_events(event, occurred_at);

CREATE UNIQUE INDEX retention_notification_key ON retention_events(notification_key) WHERE event = 'notification_sent';

CREATE UNIQUE INDEX retention_message_key ON retention_events(message_key) WHERE event = 'notification_sent' AND message_key IS NOT NULL;

CREATE TABLE miniapp_exchanges (
    digest BLOB PRIMARY KEY,
    expires_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE INDEX miniapp_exchanges_expiry ON miniapp_exchanges(expires_at);

CREATE TABLE account_deletion_applied (
    digest TEXT PRIMARY KEY
) WITHOUT ROWID;

CREATE TABLE account_deletion_files (
    path TEXT PRIMARY KEY
) WITHOUT ROWID;

CREATE TABLE beta_invites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT UNIQUE NOT NULL,
    creator_id INTEGER REFERENCES users(id),
    request_key TEXT NOT NULL,
    redeemed_by INTEGER UNIQUE REFERENCES users(id),
    created_at TEXT NOT NULL,
    redeemed_at TEXT,
    revoked_at TEXT,
    UNIQUE (creator_id, request_key),
    CHECK (creator_id IS NOT NULL OR redeemed_by IS NOT NULL),
    CHECK ((redeemed_by IS NULL) = (redeemed_at IS NULL)),
    CHECK (revoked_at IS NULL OR redeemed_by IS NULL)
);

CREATE UNIQUE INDEX mcp_oauth_grant ON mcp_oauth_codes(token_id);

CREATE TABLE mcp_oauth_cars (
    code_digest BLOB NOT NULL REFERENCES mcp_oauth_codes(digest) ON DELETE CASCADE,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    PRIMARY KEY (code_digest, car_id)
) WITHOUT ROWID;

CREATE INDEX mcp_oauth_car ON mcp_oauth_cars(car_id);

CREATE TABLE "symptoms" (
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

CREATE INDEX symptoms_car_date ON symptoms(car_id, recorded_date DESC, id DESC);

CREATE TABLE sto_shares (
    car_id INTEGER PRIMARY KEY REFERENCES cars(id) ON DELETE CASCADE,
    digest BLOB NOT NULL UNIQUE CHECK (length(digest) = 32),
    selection TEXT NOT NULL CHECK (json_valid(selection) AND json_type(selection) = 'object'),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    CHECK (expires_at > created_at)
);

-- +goose StatementBegin
CREATE TRIGGER cars_revoke_sto_share
AFTER UPDATE OF archived_at ON cars WHEN NEW.archived_at IS NOT NULL
BEGIN
    DELETE FROM sto_shares WHERE car_id = NEW.id;
END;
-- +goose StatementEnd

CREATE INDEX expenses_fuel_date_idx ON expenses(car_id, entry_date, id) WHERE category = 'fuel';

CREATE INDEX expenses_refund_idx ON expenses(car_id, refund_of_expense_id) WHERE refund_of_expense_id IS NOT NULL;

CREATE TABLE expense_links (
    car_id INTEGER NOT NULL,
    expense_id INTEGER NOT NULL,
    link_type TEXT NOT NULL CHECK (length(trim(link_type)) BETWEEN 1 AND 40),
    target_type TEXT NOT NULL CHECK (target_type IN (
        'expense', 'service_log', 'work_order', 'attachment', 'part', 'line_item',
        'document', 'supply', 'inspection', 'symptom', 'tire_set', 'external'
    )),
    target_id INTEGER NOT NULL DEFAULT 0,
    target_key TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    CHECK (CASE WHEN target_type IN ('part', 'tire_set') THEN target_key <> '' AND target_id = 0 ELSE target_id > 0 AND target_key = '' END),
    PRIMARY KEY (car_id, expense_id, link_type, target_type, target_id, target_key),
    FOREIGN KEY (car_id, expense_id) REFERENCES expenses(car_id, id) ON DELETE CASCADE
);

CREATE INDEX expense_links_target_idx ON expense_links(car_id, target_type, target_id);

-- +goose StatementBegin
CREATE TRIGGER expense_links_delete_expenses AFTER DELETE ON expenses
BEGIN
    DELETE FROM expense_links WHERE car_id=OLD.car_id AND target_type IN ('expense') AND target_id=OLD.id;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER expense_links_delete_service_logs AFTER DELETE ON service_logs
BEGIN
    DELETE FROM expense_links WHERE car_id=OLD.car_id AND target_type IN ('service_log','document') AND target_id=OLD.id;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER expense_links_delete_work_orders AFTER DELETE ON work_orders
BEGIN
    DELETE FROM expense_links WHERE car_id=OLD.car_id AND target_type IN ('work_order') AND target_id=OLD.expense_id;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER expense_links_delete_supplies AFTER DELETE ON supplies
BEGIN
    DELETE FROM expense_links WHERE car_id=OLD.car_id AND target_type IN ('supply') AND target_id=OLD.id;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER expense_links_delete_inspections AFTER DELETE ON inspections
BEGIN
    DELETE FROM expense_links WHERE car_id=OLD.car_id AND target_type IN ('inspection') AND target_id=OLD.id;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER expense_links_delete_symptoms AFTER DELETE ON symptoms
BEGIN
    DELETE FROM expense_links WHERE car_id=OLD.car_id AND target_type IN ('symptom') AND target_id=OLD.id;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER expense_links_delete_attachments AFTER DELETE ON attachments
BEGIN
    DELETE FROM expense_links WHERE car_id=OLD.car_id AND target_type IN ('attachment') AND target_id=OLD.id;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER expense_links_delete_installed_parts AFTER DELETE ON installed_parts
BEGIN
    DELETE FROM expense_links WHERE car_id=OLD.car_id AND target_type IN ('part') AND target_key=OLD.id;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER expense_links_delete_tire_sets AFTER DELETE ON tire_sets
BEGIN
    DELETE FROM expense_links WHERE car_id=OLD.car_id AND target_type IN ('tire_set') AND target_key=OLD.season;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER tire_purchase_changed AFTER UPDATE OF entry_date, category, car_id ON expenses
WHEN NEW.entry_date <> OLD.entry_date OR NEW.car_id <> OLD.car_id OR NEW.category NOT IN ('service', 'other', 'tires')
BEGIN
    UPDATE tire_sets SET purchase_expense_id = NULL
    WHERE car_id = OLD.car_id AND purchase_expense_id = OLD.id;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER work_order_prices_revoke_payment AFTER UPDATE OF amount_kopecks, entry_date, category ON expenses
WHEN OLD.amount_kopecks <> NEW.amount_kopecks OR OLD.entry_date <> NEW.entry_date OR OLD.category <> NEW.category
BEGIN
    UPDATE work_order_prices SET shared_car_id = NULL
    WHERE car_id = NEW.car_id AND service_log_id IN (
        SELECT service_log_id FROM service_log_payments WHERE car_id = NEW.car_id AND expense_id = NEW.id
    );
END;
-- +goose StatementEnd

CREATE TABLE insurance_policies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    company TEXT NOT NULL CHECK (length(company) BETWEEN 1 AND 120),
    policy_number TEXT NOT NULL CHECK (length(policy_number) BETWEEN 1 AND 80),
    kind TEXT NOT NULL CHECK (kind IN ('osago', 'kasko', 'other')),
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    premium_kopecks INTEGER CHECK (premium_kopecks IS NULL OR premium_kopecks > 0),
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (car_id, id)
);

CREATE INDEX insurance_policies_car ON insurance_policies(car_id, end_date DESC, id DESC);

CREATE INDEX attachments_car_active_idx ON attachments(car_id, id) WHERE deleted_at IS NULL;

CREATE TABLE mcp_attachment_uploads (
    digest BLOB PRIMARY KEY,
    token_id INTEGER NOT NULL REFERENCES mcp_tokens(id) ON DELETE CASCADE,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    request_key TEXT NOT NULL,
    request_hash BLOB NOT NULL,
    original_name TEXT NOT NULL,
    declared_content_type TEXT NOT NULL,
    declared_size_bytes INTEGER NOT NULL CHECK (declared_size_bytes > 0 AND declared_size_bytes <= 10485760),
    file_hash BLOB NOT NULL,
    uploaded_path TEXT,
    uploaded_content_type TEXT,
    uploaded_size_bytes INTEGER,
    uploaded_at INTEGER,
    expires_at INTEGER NOT NULL,
    UNIQUE (token_id, car_id, request_key)
) WITHOUT ROWID;

CREATE INDEX mcp_attachment_uploads_expiry_idx ON mcp_attachment_uploads(expires_at);

CREATE TABLE mcp_attachment_previews (
    digest BLOB PRIMARY KEY,
    token_id INTEGER NOT NULL REFERENCES mcp_tokens(id) ON DELETE CASCADE,
    car_id INTEGER NOT NULL,
    attachment_id INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    FOREIGN KEY (car_id, attachment_id) REFERENCES attachments(car_id, id) ON DELETE CASCADE
) WITHOUT ROWID;

CREATE INDEX mcp_attachment_previews_expiry_idx ON mcp_attachment_previews(expires_at);

-- +goose StatementBegin
CREATE TRIGGER discard_staged_attachment AFTER DELETE ON mcp_attachment_uploads
WHEN OLD.uploaded_path IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM attachments WHERE file_path = OLD.uploaded_path
)
BEGIN
    INSERT OR IGNORE INTO account_deletion_files(path) VALUES (OLD.uploaded_path);
END;
-- +goose StatementEnd

CREATE TABLE mcp_imports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    actor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('preview', 'committed', 'rolled_back')),
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    committed_at TEXT,
    rolled_back_at TEXT,
    request_digest BLOB NOT NULL,
    total INTEGER NOT NULL,
    ready INTEGER NOT NULL,
    possible INTEGER NOT NULL,
    duplicates INTEGER NOT NULL,
    invalid INTEGER NOT NULL,
    ready_kopecks INTEGER NOT NULL,
    possible_kopecks INTEGER NOT NULL,
    total_kopecks INTEGER NOT NULL,
    created_count INTEGER NOT NULL DEFAULT 0,
    skipped_count INTEGER NOT NULL DEFAULT 0,
    duplicate_count INTEGER NOT NULL DEFAULT 0,
    error_count INTEGER NOT NULL DEFAULT 0,
    created_kopecks INTEGER NOT NULL DEFAULT 0,
    UNIQUE (car_id, id)
);

CREATE INDEX mcp_imports_actor_idx ON mcp_imports(car_id, actor_id, id DESC);

CREATE TABLE mcp_import_rows (
    car_id INTEGER NOT NULL,
    import_id INTEGER NOT NULL,
    row_number INTEGER NOT NULL CHECK (row_number > 0),
    preview_status TEXT NOT NULL CHECK (preview_status IN ('ready', 'possible', 'duplicate', 'invalid')),
    commit_status TEXT CHECK (commit_status IS NULL OR commit_status IN ('created', 'skipped', 'duplicate', 'error', 'rolled_back')),
    match_row INTEGER NOT NULL DEFAULT 0,
    match_expense_id INTEGER NOT NULL DEFAULT 0,
    match_reason TEXT NOT NULL DEFAULT '',
    error_field TEXT NOT NULL DEFAULT '',
    error_message TEXT NOT NULL DEFAULT '',
    expense BLOB NOT NULL,
    expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
    PRIMARY KEY (import_id, row_number),
    FOREIGN KEY (car_id, import_id) REFERENCES mcp_imports(car_id, id) ON DELETE CASCADE
) WITHOUT ROWID;

CREATE INDEX mcp_import_rows_expense_idx ON mcp_import_rows(car_id, import_id, expense_id);

CREATE TABLE record_archives (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    record_type TEXT NOT NULL CHECK (record_type IN ('expense', 'service_log', 'odometer_reading')),
    record_id INTEGER NOT NULL,
    author_user_id INTEGER,
    payload TEXT NOT NULL CHECK (json_type(payload) = 'object'),
    archived_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    archived_at TEXT NOT NULL,
    restored_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    restored_at TEXT,
    PRIMARY KEY (car_id, record_type, record_id)
) WITHOUT ROWID;

CREATE TABLE record_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    record_type TEXT NOT NULL CHECK (record_type IN ('expense', 'service_log', 'odometer_reading')),
    record_id INTEGER NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('update', 'delete', 'restore')),
    actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    actor_display_name TEXT NOT NULL DEFAULT '',
    changes TEXT NOT NULL DEFAULT '[]' CHECK (json_type(changes) = 'array'),
    created_at TEXT NOT NULL
);

CREATE INDEX record_audit_record ON record_audit(car_id, record_type, record_id, id);

CREATE TABLE idempotency_receipts (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    operation TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    request_hash BLOB NOT NULL CHECK (length(request_hash) = 32),
    record_id INTEGER NOT NULL,
    created INTEGER NOT NULL CHECK (created IN (0, 1)),
    created_at TEXT NOT NULL,
    PRIMARY KEY (car_id, operation, idempotency_key)
);

CREATE UNIQUE INDEX odometer_readings_idempotency_key
    ON odometer_readings(car_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

CREATE INDEX expenses_insurance_date_idx ON expenses(car_id, entry_date)
    WHERE category = 'insurance';

CREATE TABLE reminder_schedule (
    car_id INTEGER PRIMARY KEY REFERENCES cars(id) ON DELETE CASCADE,
    next_run_at INTEGER,
    revision INTEGER NOT NULL DEFAULT 0
, lease_token TEXT, lease_until INTEGER NOT NULL DEFAULT 0);

CREATE INDEX reminder_schedule_due ON reminder_schedule(next_run_at)
    WHERE next_run_at IS NOT NULL;

-- +goose StatementBegin
CREATE TRIGGER schedule_new_car AFTER INSERT ON cars
BEGIN
    INSERT INTO reminder_schedule(car_id) VALUES (NEW.id);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_car_change AFTER UPDATE OF archived_at, user_id, odometer_km, odometer_updated_at ON cars
BEGIN
    UPDATE reminder_schedule SET next_run_at = CASE WHEN NEW.archived_at IS NULL THEN 0 END,
        revision = revision + 1 WHERE car_id = NEW.id;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_owner_change AFTER UPDATE OF telegram_id, notify_due_soon, notify_overdue,
    notify_monthly_report, notify_missed_fuel, whitelisted, channel_member ON users
WHEN OLD.telegram_id IS NOT NEW.telegram_id OR OLD.notify_due_soon <> NEW.notify_due_soon
    OR OLD.notify_overdue <> NEW.notify_overdue OR OLD.notify_monthly_report <> NEW.notify_monthly_report
    OR OLD.notify_missed_fuel <> NEW.notify_missed_fuel OR OLD.whitelisted <> NEW.whitelisted
    OR OLD.channel_member <> NEW.channel_member
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id IN (SELECT id FROM cars WHERE user_id = NEW.id AND archived_at IS NULL);
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_maintenance_items_insert AFTER INSERT ON maintenance_items
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_maintenance_items_update AFTER UPDATE ON maintenance_items
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_maintenance_items_delete AFTER DELETE ON maintenance_items
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = OLD.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_scheduled_reminders_insert AFTER INSERT ON scheduled_reminders
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_scheduled_reminders_update AFTER UPDATE OF remind_on ON scheduled_reminders
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_reminder_snoozes_insert AFTER INSERT ON reminder_snoozes
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_reminder_snoozes_update AFTER UPDATE ON reminder_snoozes
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_reminder_snoozes_delete AFTER DELETE ON reminder_snoozes
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = OLD.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_warranties_insert AFTER INSERT ON warranties
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_warranties_update AFTER UPDATE OF start_date, months, start_km, distance_km ON warranties
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_expenses_insert AFTER INSERT ON expenses
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_expenses_update AFTER UPDATE ON expenses
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_expenses_delete AFTER DELETE ON expenses
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = OLD.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_odometer_readings_insert AFTER INSERT ON odometer_readings
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_odometer_readings_update AFTER UPDATE ON odometer_readings
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_odometer_readings_delete AFTER DELETE ON odometer_readings
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = OLD.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

CREATE TABLE reminder_outbox (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    dedup_key TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pending','sending','uncertain','sent')),
    attempt TEXT NOT NULL,
    mileage_for TEXT,
    updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
    telegram_message_id INTEGER,
    PRIMARY KEY (car_id, dedup_key)
);

CREATE INDEX reminder_deliveries_car_id_desc_idx ON reminder_deliveries(car_id, id DESC);

CREATE INDEX telegram_intake_batches_car_expense_confirmed_idx
    ON telegram_intake_batches(car_id, expense_id) WHERE confirmed_visit = 1;

CREATE INDEX expenses_import_date_amount_idx ON expenses(car_id, entry_date, amount_kopecks);

CREATE TABLE "product_analytics_events" (
    event_key TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('activity', 'useful')),
    source TEXT NOT NULL CHECK (source IN ('web', 'miniapp', 'telegram', 'mcp', 'automation', 'unknown')),
    occurred_at TEXT NOT NULL
) WITHOUT ROWID;

CREATE INDEX product_analytics_time_idx ON product_analytics_events(occurred_at, user_id, source, kind);

CREATE INDEX product_analytics_user_idx ON product_analytics_events(user_id, source, occurred_at, kind);

CREATE TABLE "onboarding_events" (
    event_key TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    step TEXT NOT NULL CHECK (step IN ('welcome', 'car_profile', 'aha_prompt', 'first_action', 'interface_tour')),
    outcome TEXT NOT NULL CHECK (outcome IN ('viewed', 'completed', 'skipped', 'abandoned', 'sts_scanned', 'action_selected', 'dismissed')),
    detail TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL CHECK (source IN ('web', 'miniapp', 'telegram', 'mcp', 'automation', 'unknown')),
    occurred_at TEXT NOT NULL
) WITHOUT ROWID;

CREATE INDEX onboarding_events_time_idx ON onboarding_events(occurred_at, user_id, step, outcome);

CREATE INDEX onboarding_events_user_idx ON onboarding_events(user_id, step, outcome, occurred_at);

-- +goose StatementBegin
CREATE TRIGGER schedule_insurance_policies_insert AFTER INSERT ON insurance_policies
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_insurance_policies_update AFTER UPDATE OF end_date, kind ON insurance_policies
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_insurance_policies_delete AFTER DELETE ON insurance_policies
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = OLD.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

CREATE TABLE "bank_operations" (
    car_id INTEGER NOT NULL,
    batch_id INTEGER NOT NULL,
    expense_id INTEGER NOT NULL,
    fingerprint TEXT NOT NULL,
    bank TEXT NOT NULL CHECK (bank IN ('sber', 'tbank', 'alfa', 'notice', 'vtb', 'ozon', 'yandex_pay', 'raiffeisen')),
    operation_date TEXT NOT NULL,
    operation_time TEXT NOT NULL,
    amount_kopecks INTEGER NOT NULL CHECK (amount_kopecks > 0),
    merchant TEXT NOT NULL,
    rule_category TEXT,
    created_expense INTEGER NOT NULL CHECK (created_expense IN (0, 1)),
    PRIMARY KEY (car_id, fingerprint),
    FOREIGN KEY (car_id, batch_id) REFERENCES bank_imports(car_id, id) ON DELETE CASCADE,
    FOREIGN KEY (car_id, expense_id) REFERENCES expenses(car_id, id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX bank_operations_source_idx ON bank_operations(car_id, expense_id, (bank = 'notice'));

CREATE INDEX bank_operations_batch_idx ON bank_operations(car_id, batch_id);

CREATE UNIQUE INDEX expenses_external_idx ON expenses(car_id, source, external_transaction_id)
    WHERE external_transaction_id IS NOT NULL AND external_transaction_id <> '';

CREATE INDEX expenses_legacy_external_idx ON expenses(car_id, source,
    trim(external_transaction_id, char(9,10,11,12,13,32,133,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288)))
    WHERE external_transaction_id <>
    trim(external_transaction_id, char(9,10,11,12,13,32,133,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288));

-- +goose StatementBegin
CREATE TRIGGER bank_month_linked_expense_update AFTER UPDATE ON expenses
BEGIN
    UPDATE bank_months
    SET revision = revision + 1, batch_id = NULL
    WHERE car_id = NEW.car_id
      AND month NOT IN (substr(OLD.entry_date, 1, 7), substr(NEW.entry_date, 1, 7))
      AND month IN (
        SELECT substr(operation_date, 1, 7)
        FROM bank_operations
        WHERE car_id = NEW.car_id AND expense_id = NEW.id AND bank <> 'notice'
      );
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER bank_month_expense_update AFTER UPDATE ON expenses
BEGIN
    INSERT INTO bank_months(car_id, month, revision)
    SELECT OLD.car_id, substr(OLD.entry_date, 1, 7), 1
    UNION SELECT NEW.car_id, substr(NEW.entry_date, 1, 7), 1
    ON CONFLICT(car_id, month) DO UPDATE SET revision = revision + 1, batch_id = NULL;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER bank_month_link AFTER INSERT ON bank_operations
BEGIN
    INSERT INTO bank_months(car_id, month, revision)
    VALUES (NEW.car_id, substr(NEW.operation_date, 1, 7), 1)
    ON CONFLICT(car_id, month) DO UPDATE SET revision = revision + 1, batch_id = NULL;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER bank_month_unlink AFTER DELETE ON bank_operations
WHEN EXISTS (SELECT 1 FROM cars WHERE id = OLD.car_id)
BEGIN
    INSERT INTO bank_months(car_id, month, revision)
    VALUES (OLD.car_id, substr(OLD.operation_date, 1, 7), 1)
    ON CONFLICT(car_id, month) DO UPDATE SET revision = revision + 1, batch_id = NULL;
END;
-- +goose StatementEnd

CREATE TABLE car_inbound_emails (
    car_id INTEGER PRIMARY KEY REFERENCES cars(id) ON DELETE CASCADE,
    local_part TEXT NOT NULL UNIQUE CHECK (length(local_part) BETWEEN 3 AND 80),
    created_at INTEGER NOT NULL,
    last_received_at INTEGER
);

CREATE TABLE inbound_email_drafts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    callback_token TEXT NOT NULL UNIQUE,
    fingerprint TEXT NOT NULL,
    date TEXT NOT NULL,
    amount_kopecks INTEGER NOT NULL CHECK (amount_kopecks > 0),
    category TEXT NOT NULL CHECK (category IN ('fuel', 'service', 'wash', 'parking', 'insurance', 'tires', 'other')),
    merchant TEXT NOT NULL DEFAULT '',
    liters_milli INTEGER CHECK (liters_milli IS NULL OR liters_milli > 0),
    comment TEXT NOT NULL DEFAULT '',
    source_label TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'saved', 'dismissed')),
    expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    UNIQUE (car_id, fingerprint)
);

CREATE INDEX inbound_email_drafts_car_status_idx ON inbound_email_drafts(car_id, status, id DESC);

CREATE TABLE car_cheat_sheets (
    car_id INTEGER PRIMARY KEY REFERENCES cars(id) ON DELETE CASCADE,
    data_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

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
, include_tax INTEGER NOT NULL DEFAULT 1 CHECK (include_tax IN (0, 1)));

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

CREATE TABLE weather_trigger_deliveries (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('cold_tires_5c', 'frost_battery_15c')),
    season_key TEXT NOT NULL,
    sent_at TEXT NOT NULL,
    snoozed_on TEXT,
    PRIMARY KEY (user_id, car_id, trigger_kind, season_key)
);

CREATE INDEX weather_deliveries_car ON weather_trigger_deliveries(car_id);

-- +goose StatementBegin
CREATE TRIGGER schedule_weather_preference_change AFTER UPDATE OF notify_weather ON users
WHEN OLD.notify_weather <> NEW.notify_weather
BEGIN
    UPDATE reminder_schedule SET next_run_at=0, revision=revision+1
    WHERE car_id IN (SELECT id FROM cars WHERE user_id=NEW.id AND archived_at IS NULL);
END;
-- +goose StatementEnd

CREATE TABLE car_recall_checks (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    campaign_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('not_affected', 'completed', 'planned')),
    checked_at TEXT NOT NULL,
    created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    PRIMARY KEY (car_id, campaign_id)
);

CREATE INDEX car_recall_checks_author ON car_recall_checks(created_by_user_id);

CREATE TABLE weekly_digest_deliveries (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    week_key TEXT NOT NULL,
    claimed_at INTEGER NOT NULL,
    sent_at TEXT,
    telegram_message_id INTEGER,
    PRIMARY KEY (car_id, week_key)
);

-- +goose StatementBegin
CREATE TRIGGER schedule_weekly_digest_preference_change AFTER UPDATE OF notify_weekly_digest ON users
WHEN OLD.notify_weekly_digest <> NEW.notify_weekly_digest
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id IN (SELECT id FROM cars WHERE user_id = NEW.id AND archived_at IS NULL);
END;
-- +goose StatementEnd

CREATE TABLE parking_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    spot_note TEXT NOT NULL DEFAULT '',
    zone_code TEXT NOT NULL DEFAULT '',
    city_code TEXT NOT NULL DEFAULT '',
    latitude REAL,
    longitude REAL,
    photo_path TEXT NOT NULL DEFAULT '',
    photo_mime TEXT NOT NULL DEFAULT '',
    photo_size INTEGER NOT NULL DEFAULT 0,
    started_at TEXT NOT NULL,
    expires_at TEXT,
    warn_minutes INTEGER NOT NULL DEFAULT 10,
    warn_sent_at TEXT,
    warn_claim_token TEXT,
    warn_claimed_at TEXT,
    hourly_rate_kopecks INTEGER,
    expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    ended_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX idx_parking_sessions_active_car ON parking_sessions(car_id) WHERE ended_at IS NULL;

CREATE INDEX idx_parking_sessions_due_warn ON parking_sessions(expires_at) WHERE ended_at IS NULL AND expires_at IS NOT NULL AND warn_sent_at IS NULL;

CREATE TABLE car_workshops (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    master_name TEXT NOT NULL DEFAULT '' CHECK (length(master_name) <= 80),
    phone TEXT NOT NULL DEFAULT '' CHECK (length(phone) <= 40),
    address TEXT NOT NULL DEFAULT '' CHECK (length(address) <= 200),
    notes TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 500),
    rating INTEGER CHECK (rating BETWEEN 1 AND 5),
    created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX car_workshops_name ON car_workshops(car_id, lower(name));

CREATE INDEX car_workshops_author ON car_workshops(created_by_user_id);

CREATE TABLE recurring_template_confirmations (
    template_id INTEGER NOT NULL REFERENCES expense_templates(id) ON DELETE CASCADE,
    request_key TEXT NOT NULL,
    due_date TEXT NOT NULL,
    expense_id INTEGER NOT NULL,
    PRIMARY KEY (template_id, request_key)
) WITHOUT ROWID;

CREATE INDEX recurring_templates_due ON expense_templates(car_id, next_due_date)
    WHERE recurrence_kind <> '' AND last_reminded_date IS NOT next_due_date;

-- +goose StatementBegin
CREATE TRIGGER schedule_recurring_template_insert AFTER INSERT ON expense_templates
WHEN NEW.next_due_date IS NOT NULL
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER schedule_recurring_template_update AFTER UPDATE OF next_due_date ON expense_templates
WHEN NEW.next_due_date IS NOT OLD.next_due_date
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE car_id = NEW.car_id AND next_run_at IS NOT 0;
END;
-- +goose StatementEnd

CREATE TABLE ai_usage_monthly (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    car_id INTEGER NOT NULL DEFAULT 0,
    bucket TEXT NOT NULL CHECK (bucket IN ('text', 'studio')),
    month TEXT NOT NULL,
    used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, car_id, bucket, month)
);

CREATE TABLE ai_call_metrics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    feature TEXT NOT NULL,
    model TEXT NOT NULL,
    provider_host TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('ok', 'error', 'fallback')),
    latency_ms INTEGER NOT NULL DEFAULT 0,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    confirmed INTEGER NOT NULL DEFAULT 0
, confirmation_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, confirmation_car_id INTEGER REFERENCES cars(id) ON DELETE SET NULL);

CREATE INDEX ai_call_metrics_created_at ON ai_call_metrics(created_at);

CREATE TABLE ai_digest_insights (
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    period_key TEXT NOT NULL,
    summary_text TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (car_id, kind, period_key)
);

CREATE TABLE car_telemetry_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    source TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    odometer_km INTEGER,
    battery_v REAL,
    fuel_pct REAL,
    dtc_codes TEXT NOT NULL,
    external_id TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL
);

CREATE UNIQUE INDEX car_telemetry_external_id_idx
    ON car_telemetry_events(car_id, source, external_id) WHERE external_id != '';

CREATE INDEX car_telemetry_latest_idx
    ON car_telemetry_events(car_id, observed_at DESC, id DESC);

-- +goose StatementBegin
CREATE TRIGGER bmw_club_ledger BEFORE INSERT ON bmw_club_consent
WHEN (SELECT currency FROM cars WHERE id = NEW.car_id) <> 'RUB'
BEGIN
    SELECT RAISE(IGNORE);
END;
-- +goose StatementEnd

INSERT INTO product_analytics_meta (id, started_at, retention_started_at)
VALUES (1, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
ON CONFLICT (id) DO NOTHING;

-- +goose Down
-- Squashed baseline migration cannot be automatically downgraded.
SELECT 1;
