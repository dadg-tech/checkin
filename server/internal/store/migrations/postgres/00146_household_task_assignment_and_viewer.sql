-- +goose Up
ALTER TABLE car_members DROP CONSTRAINT IF EXISTS car_members_role_check;
ALTER TABLE car_members ADD CONSTRAINT car_members_role_check CHECK (role IN ('editor', 'fuel_only', 'viewer'));

ALTER TABLE garage_member_invites DROP CONSTRAINT IF EXISTS garage_member_invites_role_check;
ALTER TABLE garage_member_invites ADD CONSTRAINT garage_member_invites_role_check CHECK (role IN ('editor', 'fuel_only', 'viewer'));

ALTER TABLE maintenance_items ADD COLUMN assigned_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL;

DROP TRIGGER family_menu_update ON car_members;
CREATE TRIGGER family_menu_update
AFTER UPDATE OF revoked_at, role ON car_members FOR EACH ROW EXECUTE FUNCTION trg_family_menu_member();

CREATE INDEX maintenance_items_assigned_user ON maintenance_items(assigned_user_id) WHERE assigned_user_id IS NOT NULL;

-- +goose StatementBegin
CREATE FUNCTION trg_schedule_assignee_change() RETURNS TRIGGER AS $$
BEGIN
    UPDATE reminder_schedule SET next_run_at = 0, revision = revision + 1
    WHERE next_run_at IS DISTINCT FROM 0 AND car_id IN (
        SELECT car_id FROM maintenance_items WHERE assigned_user_id = NEW.id
    );
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
-- +goose StatementEnd
CREATE TRIGGER schedule_assignee_change
AFTER UPDATE OF telegram_id, notify_due_soon, notify_overdue ON users FOR EACH ROW
WHEN (OLD.telegram_id IS DISTINCT FROM NEW.telegram_id
    OR OLD.notify_due_soon <> NEW.notify_due_soon OR OLD.notify_overdue <> NEW.notify_overdue)
EXECUTE FUNCTION trg_schedule_assignee_change();

-- +goose Down
DROP TRIGGER schedule_assignee_change ON users;
DROP FUNCTION trg_schedule_assignee_change();
DROP INDEX maintenance_items_assigned_user;
ALTER TABLE maintenance_items DROP COLUMN assigned_user_id;

UPDATE garage_member_invites SET revoked_at = COALESCE(revoked_at, to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
WHERE role = 'viewer' AND redeemed_at IS NULL;

UPDATE car_members SET revoked_at = COALESCE(revoked_at, to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
WHERE role = 'viewer';

UPDATE garage_member_invites SET role = 'fuel_only' WHERE role = 'viewer';
DELETE FROM car_members WHERE role = 'viewer';

ALTER TABLE car_members DROP CONSTRAINT IF EXISTS car_members_role_check;
ALTER TABLE car_members ADD CONSTRAINT car_members_role_check CHECK (role IN ('editor', 'fuel_only'));

ALTER TABLE garage_member_invites DROP CONSTRAINT IF EXISTS garage_member_invites_role_check;
ALTER TABLE garage_member_invites ADD CONSTRAINT garage_member_invites_role_check CHECK (role IN ('editor', 'fuel_only'));

DROP TRIGGER family_menu_update ON car_members;
CREATE TRIGGER family_menu_update
AFTER UPDATE OF revoked_at ON car_members FOR EACH ROW EXECUTE FUNCTION trg_family_menu_member();
