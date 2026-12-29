package backup

import (
	"path/filepath"
	"strings"
	"testing"

	"checkin/server/internal/storetest"
)

func TestVerifyReferencesRequiresIncidentCaseFiles(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := storetest.Open(t, filepath.Join(t.TempDir(), "checkin.sqlite"))
	user, err := db.EnsureUserWithDefaultCar(ctx, 951, "Owner")
	if err != nil {
		t.Fatal(err)
	}
	scope, err := db.ActiveCarScope(ctx, user.ID)
	if err != nil {
		t.Fatal(err)
	}
	var id int64
	if err := db.DB.QueryRowContext(ctx, `
		INSERT INTO incident_cases(car_id, user_id, incident_date, incident_type, title, claim_status, checklist_json, created_at, updated_at)
		VALUES (?, ?, '2026-12-01', 'glass', 'Скол', 'draft', '[]', '', '') RETURNING id`,
		scope.CarID, scope.UserID).Scan(&id); err != nil {
		t.Fatal(err)
	}
	rel := "users/1/cars/1/attachments/act.pdf"
	if _, err := db.DB.ExecContext(ctx, `
		INSERT INTO incident_case_files(case_id, car_id, file_path, original_name, mime_type, size_bytes, created_at)
		VALUES (?, ?, ?, 'act.pdf', 'application/pdf', 10, '')`,
		id, scope.CarID, rel); err != nil {
		t.Fatal(err)
	}
	if _, err := verifyReferences(ctx, db, []string{"uploads/" + rel}); err != nil {
		t.Fatalf("present incident file rejected: %v", err)
	}
	if _, err := verifyReferences(ctx, db, nil); err == nil || !strings.Contains(err.Error(), "incident file") {
		t.Fatalf("missing incident file accepted: %v", err)
	}
}
