package attachmentmigration

import (
	"os"
	"path/filepath"
	"strconv"
	"testing"

	"checkin/server/internal/storetest"
	"checkin/server/internal/uploads"
)

func TestInventoryIncludesIncidentCaseFiles(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	root := t.TempDir()
	db := storetest.Open(t, filepath.Join(root, "checkin.sqlite"))
	user, err := db.EnsureUserWithDefaultCar(ctx, 901, "Owner")
	if err != nil {
		t.Fatal(err)
	}
	scope, err := db.ActiveCarScope(ctx, user.ID)
	if err != nil {
		t.Fatal(err)
	}
	rel := "users/" + strconv.FormatInt(int64(user.ID), 10) + "/cars/" + strconv.FormatInt(int64(scope.CarID), 10) + "/attachments/incident-evidence.pdf"
	data := []byte("%PDF-1.4 incident")
	path := filepath.Join(root, "uploads", filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	var caseID int64
	if err := db.DB.QueryRowContext(ctx, `
		INSERT INTO incident_cases(car_id, user_id, incident_date, incident_type, title, claim_status, checklist_json, created_at, updated_at)
		VALUES (?, ?, '2026-12-01', 'accident', 'ДТП', 'draft', '[]', '', '') RETURNING id`,
		scope.CarID, scope.UserID).Scan(&caseID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `
		INSERT INTO incident_case_files(case_id, car_id, file_path, original_name, mime_type, size_bytes, created_at)
		VALUES (?, ?, ?, 'act.pdf', 'application/pdf', ?, '')`,
		caseID, scope.CarID, rel, len(data)); err != nil {
		t.Fatal(err)
	}
	files := uploads.NewLocal(filepath.Join(root, "uploads"))
	entries, err := inventory(ctx, db.DB, files, files, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Key != rel || entries[0].Size != int64(len(data)) ||
		len(entries[0].Sources) != 1 || entries[0].Sources[0] != "incident" {
		t.Fatalf("entries = %+v", entries)
	}
	if !validKey("incident", entry{Key: rel, Owner: int64(user.ID), Car: int64(scope.CarID)}) {
		t.Fatal("valid incident key rejected")
	}
	if validKey("incident", entry{Key: "users/1/cars/1/other/act.pdf", Owner: 1, Car: 1}) {
		t.Fatal("invalid incident key accepted")
	}
}
