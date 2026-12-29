package attachmentmigration

import (
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/storetest"
	"checkin/server/internal/uploads"
)

func TestInventoryIncludesSymptomAttachments(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	db := storetest.Open(t, filepath.Join(dir, "checkin.sqlite"))
	ctx := t.Context()
	user, err := db.EnsureUserWithDefaultCar(ctx, 97001, "Owner")
	if err != nil {
		t.Fatal(err)
	}
	scope, err := db.ActiveCarScope(ctx, user.ID)
	if err != nil {
		t.Fatal(err)
	}
	car := db.ForCar(scope)
	symptom, _, err := car.CreateSymptom(ctx, domain.Symptom{Date: "2026-12-01", Note: "Стук"}, "")
	if err != nil {
		t.Fatal(err)
	}
	key := fmt.Sprintf("users/%d/cars/%d/symptoms/voice.webm", scope.UserID, scope.CarID)
	data := []byte("encrypted-ish audio bytes")
	diskPath := filepath.Join(dir, "uploads", filepath.FromSlash(key))
	if err := os.MkdirAll(filepath.Dir(diskPath), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(diskPath, data, 0600); err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256(data)
	if _, err := car.CreateSymptomAttachment(ctx, domain.SymptomAttachment{
		SymptomID: symptom.ID, MediaKind: "audio", ContentType: "audio/webm",
		FilePath: key, FileDigest: digest[:], SizeBytes: int64(len(data)), DurationSec: new(1.5),
	}); err != nil {
		t.Fatal(err)
	}
	files := uploads.NewLocal(filepath.Join(dir, "uploads"))
	entries, err := inventory(ctx, db.DB, files, files, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Key != key || entries[0].Size != int64(len(data)) ||
		entries[0].Owner != int64(scope.UserID) || entries[0].Car != int64(scope.CarID) ||
		!slices.Equal(entries[0].Sources, []string{"symptom_attachment"}) {
		t.Fatalf("inventory = %+v", entries)
	}
}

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
