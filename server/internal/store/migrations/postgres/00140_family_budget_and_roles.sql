-- +goose Up
ALTER TABLE car_members DROP CONSTRAINT IF EXISTS car_members_role_check;
ALTER TABLE car_members ADD CONSTRAINT car_members_role_check CHECK (role IN ('editor', 'fuel_only'));

ALTER TABLE garage_member_invites ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'editor' CHECK (role IN ('editor', 'fuel_only'));

CREATE TABLE car_family_budgets (
    car_id BIGINT PRIMARY KEY REFERENCES cars(id) ON DELETE CASCADE,
    monthly_limit_minor BIGINT NOT NULL DEFAULT 0 CHECK (monthly_limit_minor >= 0),
    split_mode TEXT NOT NULL DEFAULT 'equal' CHECK (split_mode IN ('equal', 'custom')),
    custom_shares_json TEXT NOT NULL DEFAULT '{}' CHECK (custom_shares_json IS JSON OBJECT),
    currency TEXT NOT NULL DEFAULT 'RUB',
    updated_at TEXT NOT NULL
);

-- +goose Down
-- Rolling back must never widen fuel_only grants or pending invites to editor.
UPDATE garage_member_invites
SET revoked_at = COALESCE(revoked_at, to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
WHERE role = 'fuel_only' AND redeemed_at IS NULL;
UPDATE car_members
SET revoked_at = COALESCE(revoked_at, to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
WHERE role = 'fuel_only';
UPDATE car_members SET role = 'editor' WHERE role = 'fuel_only';
DROP TABLE car_family_budgets;
ALTER TABLE garage_member_invites DROP COLUMN IF EXISTS role;
ALTER TABLE car_members DROP CONSTRAINT IF EXISTS car_members_role_check;
ALTER TABLE car_members ADD CONSTRAINT car_members_role_check CHECK (role = 'editor');
