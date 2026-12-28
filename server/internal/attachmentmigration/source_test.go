package attachmentmigration

import (
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"slices"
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
