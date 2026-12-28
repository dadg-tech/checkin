-- +goose Up
CREATE TABLE benchmark_consents (
    car_id INTEGER PRIMARY KEY REFERENCES cars(id) ON DELETE CASCADE,
    make TEXT NOT NULL,
    model TEXT NOT NULL,
    generation TEXT NOT NULL DEFAULT '',
    year_band TEXT NOT NULL DEFAULT '',
    engine TEXT NOT NULL DEFAULT '',
    fuel_type TEXT NOT NULL DEFAULT '',
    cohort_key TEXT NOT NULL,
    consented_at TEXT NOT NULL
);
CREATE INDEX benchmark_consents_cohort ON benchmark_consents(cohort_key);

CREATE TABLE incident_cases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    incident_date TEXT NOT NULL,
    incident_type TEXT NOT NULL CHECK (incident_type IN ('accident', 'glass', 'theft', 'vandalism', 'weather', 'other')),
    title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 160),
    location_note TEXT NOT NULL DEFAULT '',
    insurance_policy_id INTEGER REFERENCES insurance_policies(id) ON DELETE SET NULL,
    claim_number TEXT NOT NULL DEFAULT '',
    claim_status TEXT NOT NULL CHECK (claim_status IN ('draft', 'reported', 'adjuster', 'approved', 'paid', 'repaired', 'closed')),
    estimated_damage_minor INTEGER CHECK (estimated_damage_minor IS NULL OR estimated_damage_minor >= 0),
    payout_minor INTEGER CHECK (payout_minor IS NULL OR payout_minor >= 0),
    checklist_json TEXT NOT NULL DEFAULT '[]' CHECK (json_type(checklist_json) = 'array'),
    notes TEXT NOT NULL DEFAULT '',
    linked_expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
    linked_service_log_id INTEGER REFERENCES service_logs(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (car_id, id)
);
CREATE INDEX incident_cases_car ON incident_cases(car_id, incident_date DESC, id DESC);

CREATE TABLE incident_case_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    case_id INTEGER NOT NULL,
    car_id INTEGER NOT NULL REFERENCES cars(id) ON DELETE CASCADE,
    file_path TEXT NOT NULL UNIQUE,
    original_name TEXT NOT NULL DEFAULT '',
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
    created_at TEXT NOT NULL,
    UNIQUE (car_id, id),
    FOREIGN KEY (car_id, case_id) REFERENCES incident_cases(car_id, id) ON DELETE CASCADE
);
CREATE INDEX incident_case_files_case ON incident_case_files(car_id, case_id, id);

-- +goose Down
DROP INDEX incident_case_files_case;
DROP TABLE incident_case_files;
DROP INDEX incident_cases_car;
DROP TABLE incident_cases;
DROP INDEX benchmark_consents_cohort;
DROP TABLE benchmark_consents;
