package backup

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/accountdeletion"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"checkin/server/internal/storetest"
	"checkin/server/internal/uploads"
	"filippo.io/age"
)

func TestRestoreInvalidatesFamilyAccessAndInvitations(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	src := t.TempDir()
	registry := saveTestRegistry(t, src)
	db := storetest.Open(t, filepath.Join(src, "checkin.sqlite"))
	db.SetOwnerTelegramID(101)
	owner, err := db.EnsureUserWithDefaultCar(ctx, 101, "Owner")
	if err != nil {
		t.Fatal(err)
	}
	scope, err := db.ActiveCarScope(ctx, owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	issue := func(key string) string {
		t.Helper()
		invite, _, err := db.CreateFamilyInvite(ctx, owner.ID, scope.CarID, key)
		if err != nil {
			t.Fatal(err)
		}
		_, code, ok := strings.Cut(invite.WithLinks("checkin_bot").URL, "?start=fam_")
		if !ok {
			t.Fatal("missing family link")
		}
		return code
	}
	member, err := db.AdmitGarageMember(ctx, 102, "Editor", issue("editor"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.AuthorizeCar(ctx, member.ID, scope.CarID, store.PermRead); err != nil {
		t.Fatal(err)
	}
	pending := issue("pending")
	invites, err := store.NewInvitations(db, 101, "checkin_bot")
	if err != nil {
		t.Fatal(err)
	}
	friend, err := invites.Create(ctx, owner.ID, "friend")
	if err != nil {
		t.Fatal(err)
	}
	_, code, ok := strings.Cut(friend.URL, "?start=inv_")
	if !ok {
		t.Fatal("missing friend link")
	}
	archivePath := filepath.Join(t.TempDir(), "snapshot.tar.gz")
	snapshotPath := filepath.Join(t.TempDir(), "snapshot.sqlite")
	if err := db.Backup(ctx, snapshotPath); err != nil {
		t.Fatal(err)
	}
	var archive bytes.Buffer
	if err := writeArchive(ctx, db, snapshotPath, src, &archive); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(archivePath, archive.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	if err := db.RemoveFamilyMember(ctx, owner.ID, member.ID, scope.CarID); err != nil {
		t.Fatal(err)
	}
	dst := t.TempDir()
	if _, err := restoreFile(t, ctx, archivePath, dst, false, registry); err != nil {
		t.Fatal(err)
	}
	restored := storetest.OpenSQLite(t, filepath.Join(dst, "checkin.sqlite"))
	if _, err := restored.AuthorizeCar(ctx, owner.ID, scope.CarID, store.PermRead); err != nil {
		t.Fatal(err)
	}
	if _, err := restored.AuthorizeCar(ctx, member.ID, scope.CarID, store.PermRead); !errors.Is(err, store.ErrNotFound) {
		t.Errorf("restored editor access: %v", err)
	}
	if _, err := restored.AdmitGarageMember(ctx, 103, "Guest", pending); !errors.Is(err, store.ErrInviteInvalid) {
		t.Errorf("restored family invitation: %v", err)
	}
	if _, err := restored.AdmitTelegramUser(ctx, 104, "Friend", code); !errors.Is(err, store.ErrInviteInvalid) {
		t.Errorf("restored friend invitation: %v", err)
	}
}

func TestBackupAndRestoreCleanInstance(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	srcDir := t.TempDir()
	registry := saveTestRegistry(t, srcDir)
	db := storetest.Open(t, filepath.Join(srcDir, "checkin.sqlite"))
	const ownerID = 123456789
	user, err := db.EnsureUserWithDefaultCar(ctx, ownerID, "Owner")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.UpdateNotifications(ctx, user.ID, domain.NotificationSettingsPatch{DueSoon: new(false), MonthlyReport: new(false), WeeklyDigest: new(false), MissedFuel: new(false)}); err != nil {
		t.Fatal(err)
	}
	scope, err := db.ActiveCarScope(ctx, user.ID)
	if err != nil {
		t.Fatal(err)
	}
	car := db.ForCar(scope)
	carDir := fmt.Sprintf("users/%d/cars/%d", user.ID, scope.CarID)

	// Write a car photo and an expense attachment.
	carPhotoBytes := []byte{0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3, 4}
	carPhotoName := carDir + "/car-test.jpg"
	carCT := "image/jpeg"
	if err := os.MkdirAll(filepath.Join(srcDir, "uploads", carDir, "attachments"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(srcDir, "uploads", carPhotoName), carPhotoBytes, 0600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.ReplacePhoto(ctx, &carPhotoName, &carCT); err != nil {
		t.Fatal(err)
	}

	exp, _, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{
		Date:     "2026-12-11",
		Category: domain.Fuel,
		Amount:   320000,
		Comment:  "Чек АЗС",
		Source:   domain.Photo,
	}, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	attBytes := []byte("%PDF-1.4\nreceipt-data")
	attRel := carDir + "/attachments/att-test.pdf"
	if err := os.WriteFile(filepath.Join(srcDir, "uploads", filepath.FromSlash(attRel)), attBytes, 0600); err != nil {
		t.Fatal(err)
	}
	expID := exp.ID
	if _, err := car.CreateAttachment(ctx, domain.Attachment{
		ExpenseID:    &expID,
		FilePath:     attRel,
		OriginalName: "receipt.pdf",
		ContentType:  "application/pdf",
		SizeBytes:    int64(len(attBytes)),
	}); err != nil {
		t.Fatal(err)
	}

	bankItems := []domain.BankItem{{
		Fingerprint: strings.Repeat("a", 64), Bank: "tbank", Date: exp.Date, AmountKopecks: exp.Amount,
		Merchant: "Лукойл", Category: exp.Category, Remember: true, LinkExpenseID: exp.ID,
	}}
	bank, err := car.ImportBank(ctx, "statement", bankItems)
	if err != nil {
		t.Fatal(err)
	}
	tplAmt := domain.Kopecks(320000)
	tplLiters := int64(42000)
	if _, _, err := car.CreateTemplateWithKey(ctx, domain.ExpenseTemplate{
		Name:     "АЗС Лукойл 95",
		Category: domain.Fuel,
		Amount:   &tplAmt,
		LitersML: &tplLiters,
		Comment:  "Лукойл АИ-95",
	}, ""); err != nil {
		t.Fatal(err)
	}

	digest := bytes.Repeat([]byte{7}, 32)
	if _, err := db.IssueMCPToken(ctx, user.ID, "client", digest, time.Now(), store.MCPRead); err != nil {
		t.Fatal(err)
	}
	today := domain.Today()
	pending, _, err := car.CreateReminder(ctx, "Проверить давление", today, "pending")
	if err != nil {
		t.Fatal(err)
	}
	sent, _, err := car.CreateReminder(ctx, "Проверить масло", today, "delivered")
	if err != nil {
		t.Fatal(err)
	}
	if err := car.MarkReminderSent(ctx, sent, domain.Timestamp()); err != nil {
		t.Fatal(err)
	}
	autoDigest := bytes.Repeat([]byte{9}, 32)
	if _, err := db.IssueAutomationToken(ctx, scope, "shortcut", domain.AutomationFuel, autoDigest, time.Now()); err != nil {
		t.Fatal(err)
	}
	db.SetOwnerTelegramID(ownerID)
	if _, _, err := car.CreateReading(ctx, 45000, today); err != nil {
		t.Fatal(err)
	}
	dossier, err := car.ShareDossier(ctx)
	if err != nil {
		t.Fatal(err)
	}
	transfer, err := db.CreateHistoryTransfer(ctx, user.ID, scope.CarID)
	if err != nil {
		t.Fatal(err)
	}

	other, err := db.EnsureUserWithDefaultCar(ctx, ownerID+1, "Other owner")
	if err != nil {
		t.Fatal(err)
	}
	otherScope, err := db.ActiveCarScope(ctx, other.ID)
	if err != nil {
		t.Fatal(err)
	}
	otherDir := fmt.Sprintf("users/%d/cars/%d", other.ID, otherScope.CarID)
	otherPhoto := otherDir + "/car-test.jpg"
	otherPhotoBytes := []byte{0xFF, 0xD8, 0xFF, 0xE0, 5, 6, 7, 8}
	if err := os.MkdirAll(filepath.Join(srcDir, "uploads", otherDir), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(srcDir, "uploads", otherPhoto), otherPhotoBytes, 0600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := db.ForCar(otherScope).ReplacePhoto(ctx, &otherPhoto, &carCT); err != nil {
		t.Fatal(err)
	}
	if err := db.ArchiveCar(ctx, other.ID, otherScope.CarID); err != nil {
		t.Fatal(err)
	}

	recording := carDir + "/symptoms/noise.ogg"
	data := []byte("OggS\x00noise")
	if err := os.MkdirAll(filepath.Join(srcDir, "uploads", carDir, "symptoms"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(srcDir, "uploads", recording), data, 0600); err != nil {
		t.Fatal(err)
	}
	entry, _, err := car.CreateSymptom(ctx, domain.Symptom{
		Date: "2026-12-11", Note: "Стук", FilePath: recording, ContentType: "audio/ogg",
	}, "sound", "front")
	if err != nil {
		t.Fatal(err)
	}
	symptomAttachment := carDir + "/symptoms/cough.webm"
	symptomAttachmentData := []byte("symptom attachment bytes")
	if err := os.WriteFile(filepath.Join(srcDir, "uploads", filepath.FromSlash(symptomAttachment)), symptomAttachmentData, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := car.CreateSymptomAttachment(ctx, domain.SymptomAttachment{
		SymptomID: entry.ID, MediaKind: "audio", ContentType: "audio/webm",
		FilePath: symptomAttachment, FileDigest: make([]byte, 32), DurationSec: new(1.5),
		SizeBytes: int64(len(symptomAttachmentData)),
	}); err != nil {
		t.Fatal(err)
	}
	if err := uploads.MarkEncryptionEnabled(filepath.Join(srcDir, "uploads")); err != nil {
		t.Fatal(err)
	}
	archivePath := filepath.Join(t.TempDir(), "checkin-backup.tar.gz")
	identity, err := age.GenerateHybridIdentity()
	if err != nil {
		t.Fatal(err)
	}
	encrypted := archivePath + ".age"
	recipients := []age.Recipient{identity.Recipient()}
	if err := Create(ctx, db, srcDir, encrypted, io.Discard, recipients); err != nil {
		t.Fatalf("create backup: %v", err)
	}
	archiveBytes, err := os.ReadFile(encrypted)
	if err != nil {
		t.Fatal(err)
	}
	decrypted, err := age.Decrypt(bytes.NewReader(archiveBytes), identity)
	if err != nil {
		t.Fatal(err)
	}
	archive, err := io.ReadAll(decrypted)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(archivePath, archive, 0600); err != nil {
		t.Fatal(err)
	}

	// Restore into a completely clean directory.
	dstDir := filepath.Join(t.TempDir(), "clean-instance")
	report, err := restoreFile(t, ctx, archivePath, dstDir, false, registry)
	if err != nil {
		t.Fatalf("RestoreArchive: %v", err)
	}
	if !report.DBRestored || report.FilesRestored != 6 || report.AttachmentsVerified != 2 {
		t.Fatalf("unexpected restore report: %+v", report)
	}

	if err := uploads.CheckEncryptionConfig(filepath.Join(dstDir, "uploads"), nil); !errors.Is(err, uploads.ErrMissingKey) {
		t.Fatalf("restored encryption marker was not enforced: %v", err)
	}

	// Second restore without --force must refuse to overwrite existing DB.
	if _, err := restoreFile(t, ctx, archivePath, dstDir, false, registry); err == nil {
		t.Fatal("expected RestoreArchive without force to fail on existing database")
	}

	// Open the restored instance and verify database + exact file bytes.
	restoredDB, err := store.Open(ctx, filepath.Join(dstDir, "checkin.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { restoredDB.DB.Close() })
	if id, _, err := restoredDB.MCPTokenAccess(ctx, digest, time.Now()); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("restored token must be unusable, user ID = %v, err = %v", id, err)
	}
	if auth, err := restoredDB.AuthenticateAutomationToken(ctx, autoDigest, time.Now()); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("restored automation token must be unusable, auth = %+v, err = %v", auth, err)
	}
	if _, err := restoredDB.Dossier(ctx, dossier, today); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("restored dossier link must be unusable: %v", err)
	}
	if _, err := restoredDB.HistoryTransferName(ctx, transfer); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("restored transfer must be unusable: %v", err)
	}

	restoredUser, err := restoredDB.User(ctx, user.ID)
	if err != nil || restoredUser.Notifications != (domain.NotificationSettings{Overdue: true}) {
		t.Fatalf("restored notifications = %+v, error = %v", restoredUser.Notifications, err)
	}
	restoredScope, err := restoredDB.CarScope(ctx, user.ID, scope.CarID)
	if err != nil {
		t.Fatal(err)
	}
	restoredCar := restoredDB.ForCar(restoredScope)
	if replay, err := restoredCar.ImportBank(ctx, "statement", bankItems); err != nil || replay != bank {
		t.Fatalf("bank retry after restore: %+v, %v", replay, err)
	}
	history, err := restoredCar.BankHistory(ctx, exp.Date, exp.Date)
	if err != nil || history.Last == nil || *history.Last != bank.Batch || history.Rules["Лукойл"] != exp.Category ||
		len(history.Entries) != 1 || history.Entries[0].ExpenseID != exp.ID || history.Entries[0].Fingerprint != bankItems[0].Fingerprint {
		t.Fatalf("bank import after restore: %+v, %v", history, err)
	}
	if err := restoredCar.UndoBank(ctx, bank.Batch.ID); err != nil {
		t.Fatalf("undo restored bank link: %v", err)
	}
	view, err := restoredCar.ServiceMap(ctx)
	if err != nil || len(view.Assignments) != 1 || view.Assignments[0].Target != "symptom" ||
		view.Assignments[0].ID != entry.ID || len(view.Assignments[0].Zones) != 1 || view.Assignments[0].Zones[0] != "front" {
		t.Fatalf("restored assignments = %+v, err = %v", view.Assignments, err)
	}
	symptom, err := restoredCar.Symptom(ctx, entry.ID)
	if err != nil || symptom.Note != entry.Note || symptom.FilePath != recording {
		t.Fatalf("restored symptom = %+v, err = %v", symptom, err)
	}
	gotAudio, err := os.ReadFile(filepath.Join(dstDir, "uploads", recording))
	if err != nil || !bytes.Equal(gotAudio, data) {
		t.Fatalf("restored recording mismatch: %v", err)
	}
	restoredAttachments, err := restoredCar.SymptomAttachments(ctx, entry.ID)
	if err != nil || len(restoredAttachments) != 1 || restoredAttachments[0].FilePath != symptomAttachment {
		t.Fatalf("restored symptom attachments = %+v, err = %v", restoredAttachments, err)
	}
	gotSymptomAttachment, err := os.ReadFile(filepath.Join(dstDir, "uploads", filepath.FromSlash(symptomAttachment)))
	if err != nil || !bytes.Equal(gotSymptomAttachment, symptomAttachmentData) {
		t.Fatalf("restored symptom attachment mismatch: %v", err)
	}
	due, err := restoredCar.DueReminders(ctx, today)
	if err != nil || len(due) != 1 || due[0].ID != pending {
		t.Fatalf("restored reminders = %+v, err = %v", due, err)
	}
	if id, created, err := restoredCar.CreateReminder(ctx, "Проверить масло", today, "delivered"); err != nil || created || id != sent {
		t.Fatalf("restored reminder replay = %d, created = %v, err = %v", id, created, err)
	}
	expenses, err := restoredCar.Expenses(ctx, "2026-12")
	if err != nil || len(expenses) != 1 || expenses[0].Amount != 320000 || expenses[0].AttachmentCount != 1 {
		t.Fatalf("restored expenses = %+v, err = %v", expenses, err)
	}
	gotPhoto, err := os.ReadFile(filepath.Join(dstDir, "uploads", carPhotoName))
	if err != nil || !bytes.Equal(gotPhoto, carPhotoBytes) {
		t.Fatalf("restored car photo mismatch, err = %v", err)
	}
	gotPhoto, err = os.ReadFile(filepath.Join(dstDir, "uploads", otherPhoto))
	if err != nil || !bytes.Equal(gotPhoto, otherPhotoBytes) {
		t.Fatalf("restored archived car photo mismatch, err = %v", err)
	}
	gotAtt, err := os.ReadFile(filepath.Join(dstDir, "uploads", filepath.FromSlash(attRel)))
	if err != nil || !bytes.Equal(gotAtt, attBytes) {
		t.Fatalf("restored attachment mismatch, err = %v", err)
	}
	templates, err := restoredCar.Templates(ctx)
	if err != nil || len(templates) != 1 || templates[0].Name != "АЗС Лукойл 95" || templates[0].Amount == nil || *templates[0].Amount != 320000 || templates[0].LitersML == nil || *templates[0].LitersML != 42000 {
		t.Fatalf("restored templates = %+v, err = %v", templates, err)
	}

	missingAudio := filepath.Join(t.TempDir(), "missing-audio.tar.gz")
	copyArchiveWithout(t, archivePath, missingAudio, "uploads/"+recording)
	if _, err := restoreFile(t, ctx, missingAudio, dstDir, true, registry); err == nil {
		t.Fatal("restore accepted an archive missing a symptom recording")
	}
	missingSymptomAttachment := filepath.Join(t.TempDir(), "missing-symptom-attachment.tar.gz")
	copyArchiveWithout(t, archivePath, missingSymptomAttachment, "uploads/"+symptomAttachment)
	if _, err := restoreFile(t, ctx, missingSymptomAttachment, dstDir, true, registry); err == nil {
		t.Fatal("restore accepted an archive missing a symptom attachment")
	}
	incompleteArchive := filepath.Join(t.TempDir(), "incomplete.tar.gz")
	copyArchiveWithout(t, archivePath, incompleteArchive, "uploads/"+otherPhoto)
	if _, err := restoreFile(t, ctx, incompleteArchive, dstDir, true, registry); err == nil {
		t.Fatal("restore accepted an archive missing an archived car's photo")
	}
	gotPhoto, err = os.ReadFile(filepath.Join(dstDir, "uploads", otherPhoto))
	if err != nil || !bytes.Equal(gotPhoto, otherPhotoBytes) {
		t.Fatalf("failed restore changed the target: %v", err)
	}
}

func TestRestoreDeletionCutoffKeepsReturnedAccount(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	src := t.TempDir()
	registry := saveTestRegistry(t, src)
	db := storetest.Open(t, filepath.Join(src, "checkin.sqlite"))
	const telegramID = 900185
	writePhoto := func(rel string, content []byte) {
		t.Helper()
		path := filepath.Join(src, "uploads", filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, content, 0600); err != nil {
			t.Fatal(err)
		}
	}
	archiveFile := func(name string) string {
		t.Helper()
		snapshot := filepath.Join(t.TempDir(), name+".sqlite")
		if err := db.Backup(ctx, snapshot); err != nil {
			t.Fatal(err)
		}
		var archive bytes.Buffer
		if err := writeArchive(ctx, db, snapshot, src, &archive); err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(t.TempDir(), name+".tar.gz")
		if err := os.WriteFile(path, archive.Bytes(), 0600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	restore := func(archive, dir string, registry *accountdeletion.Registry) RestoreReport {
		t.Helper()
		file, err := os.Open(archive)
		if err != nil {
			t.Fatal(err)
		}
		defer file.Close()
		report, err := RestoreArchive(ctx, file, dir, RestoreOptions{Registry: registry})
		if err != nil {
			t.Fatalf("RestoreArchive: %v", err)
		}
		return report
	}

	oldAccount, err := db.EnsureUserWithDefaultCar(ctx, telegramID, "Old")
	if err != nil {
		t.Fatal(err)
	}
	oldScope, err := db.ActiveCarScope(ctx, oldAccount.ID)
	if err != nil {
		t.Fatal(err)
	}
	oldRel := fmt.Sprintf("users/%d/cars/%d/car-old.jpg", oldAccount.ID, oldScope.CarID)
	writePhoto(oldRel, []byte("old-account-canary"))
	ct := "image/jpeg"
	if _, _, err := db.ForCar(oldScope).ReplacePhoto(ctx, &oldRel, &ct); err != nil {
		t.Fatal(err)
	}
	oldArchive := archiveFile("before-delete")

	time.Sleep(2 * time.Millisecond)
	digest := registry.Digest(telegramID)
	firstConfirmed := time.Now().UTC()
	registry.Entries[digest] = firstConfirmed
	if err := registry.Save(filepath.Join(src, accountdeletion.RegistryName)); err != nil {
		t.Fatal(err)
	}
	report, err := db.ApplyAccountDeletions(ctx, registry, filepath.Join(src, "uploads"))
	if err != nil || report.AccountsRemoved != 1 {
		t.Fatalf("delete old account: report=%+v err=%v", report, err)
	}

	time.Sleep(2 * time.Millisecond)
	returned, err := db.EnsureUserWithDefaultCar(ctx, telegramID, "Returned")
	if err != nil {
		t.Fatal(err)
	}
	if returned.ID == oldAccount.ID {
		t.Fatal("returned account reused old user ID")
	}
	newScope, err := db.ActiveCarScope(ctx, returned.ID)
	if err != nil {
		t.Fatal(err)
	}
	newRel := fmt.Sprintf("users/%d/cars/%d/car-new.jpg", returned.ID, newScope.CarID)
	writePhoto(newRel, []byte("returned-account-canary"))
	if _, _, err := db.ForCar(newScope).ReplacePhoto(ctx, &newRel, &ct); err != nil {
		t.Fatal(err)
	}
	if _, _, err := db.ForCar(newScope).CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: "2026-12-16", Category: domain.Fuel, Amount: 123400, Source: domain.Manual,
	}, "", nil); err != nil {
		t.Fatal(err)
	}
	newArchive := archiveFile("after-return")

	oldTarget := filepath.Join(t.TempDir(), "old-restore")
	if report := restore(oldArchive, oldTarget, registry); report.AccountsRemoved != 1 {
		t.Fatalf("old backup deletion report = %+v", report)
	}
	oldRestored := storetest.OpenSQLite(t, filepath.Join(oldTarget, "checkin.sqlite"))
	if _, err := oldRestored.UserByTelegram(ctx, telegramID); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("old backup resurrected deleted account: %v", err)
	}
	if _, err := os.Stat(filepath.Join(oldTarget, "uploads", filepath.FromSlash(oldRel))); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("old backup resurrected deleted photo: %v", err)
	}

	newTarget := filepath.Join(t.TempDir(), "new-restore")
	if report := restore(newArchive, newTarget, registry); report.AccountsRemoved != 0 {
		t.Fatalf("new backup unexpectedly removed the returned account: %+v", report)
	}
	newRestored := storetest.OpenSQLite(t, filepath.Join(newTarget, "checkin.sqlite"))
	kept, err := newRestored.UserByTelegram(ctx, telegramID)
	if err != nil || kept.ID != returned.ID || kept.DisplayName != "Returned" {
		t.Fatalf("new backup lost returned account: %+v (%v)", kept, err)
	}
	var expenses int
	if err := newRestored.DB.QueryRowContext(ctx, `
		SELECT count(*) FROM expenses JOIN cars ON cars.id = expenses.car_id WHERE cars.user_id = ?`, kept.ID).Scan(&expenses); err != nil || expenses != 1 {
		t.Fatalf("new backup lost returned account expenses: %d (%v)", expenses, err)
	}
	photo, err := os.ReadFile(filepath.Join(newTarget, "uploads", filepath.FromSlash(newRel)))
	if err != nil || string(photo) != "returned-account-canary" {
		t.Fatalf("new backup lost returned account photo: %q (%v)", photo, err)
	}

	time.Sleep(2 * time.Millisecond)
	secondConfirmed := time.Now().UTC()
	stale := &accountdeletion.Registry{Key: registry.Key, Entries: map[string]time.Time{digest: firstConfirmed}}
	registry.Entries[digest] = secondConfirmed
	if err := registry.Save(filepath.Join(src, accountdeletion.RegistryName)); err != nil {
		t.Fatal(err)
	}
	pendingArchive := archiveFile("before-second-delete-replay")
	staleTarget := filepath.Join(t.TempDir(), "stale-restore")
	if _, err := restoreFile(t, ctx, pendingArchive, staleTarget, false, stale); err == nil ||
		!strings.Contains(err.Error(), "current deletion registry") {
		t.Fatalf("restore accepted stale cutoff or failed for the wrong reason: %v", err)
	}
	if _, err := os.Stat(filepath.Join(staleTarget, dbFileName)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("rejected restore published a database: %v", err)
	}
	report, err = db.ApplyAccountDeletions(ctx, registry, filepath.Join(src, "uploads"))
	if err != nil || report.AccountsRemoved != 1 {
		t.Fatalf("re-delete returned account: report=%+v err=%v", report, err)
	}
	purgedTarget := filepath.Join(t.TempDir(), "purged-restore")
	if report := restore(pendingArchive, purgedTarget, registry); report.AccountsRemoved != 1 {
		t.Fatalf("repeated deletion restore report = %+v", report)
	}
	purgedRestored := storetest.OpenSQLite(t, filepath.Join(purgedTarget, "checkin.sqlite"))
	if _, err := purgedRestored.UserByTelegram(ctx, telegramID); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("repeated deletion resurrected returned account: %v", err)
	}
	if _, err := os.Stat(filepath.Join(purgedTarget, "uploads", filepath.FromSlash(newRel))); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("repeated deletion resurrected returned photo: %v", err)
	}
}

func copyArchiveWithout(t *testing.T, source, target, excluded string) {
	t.Helper()
	in, err := os.Open(source)
	if err != nil {
		t.Fatal(err)
	}
	defer in.Close()
	reader, err := gzip.NewReader(in)
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Close()
	tr := tar.NewReader(reader)

	out, err := os.Create(target)
	if err != nil {
		t.Fatal(err)
	}
	writer := gzip.NewWriter(out)
	tw := tar.NewWriter(writer)
	for {
		header, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		if header.Name == excluded {
			continue
		}
		if err := tw.WriteHeader(header); err != nil {
			t.Fatal(err)
		}
		if _, err := io.Copy(tw, tr); err != nil {
			t.Fatal(err)
		}
	}
	if err := errors.Join(tw.Close(), writer.Close(), out.Close()); err != nil {
		t.Fatal(err)
	}
}

func TestRestoreRejectsPathTraversal(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	archivePath := filepath.Join(t.TempDir(), "malicious.tar.gz")

	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	payload := []byte("evil")
	if err := tw.WriteHeader(&tar.Header{Name: "../outside.txt", Mode: 0600, Size: int64(len(payload))}); err != nil {
		t.Fatal(err)
	}
	if _, err := tw.Write(payload); err != nil {
		t.Fatal(err)
	}
	_ = tw.Close()
	_ = gz.Close()

	if err := os.WriteFile(archivePath, buf.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}

	if _, err := restoreFile(t, ctx, archivePath, filepath.Join(t.TempDir(), "out"), false, accountdeletion.NewRegistry()); err == nil {
		t.Fatal("expected RestoreArchive to reject path traversal")
	}
}

func TestRestoreLegacyBackupWithoutAutomationTokens(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	srcDir := t.TempDir()
	registry := saveTestRegistry(t, srcDir)
	db := storetest.OpenSQLite(t, filepath.Join(srcDir, "checkin.sqlite"))
	user, err := db.EnsureUserWithDefaultCar(ctx, 123456789, "Owner")
	if err != nil {
		t.Fatal(err)
	}
	digest := bytes.Repeat([]byte{5}, 32)
	if _, err := db.IssueMCPToken(ctx, user.ID, "legacy-mcp", digest, time.Now(), store.MCPRead); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `DROP TABLE automation_tokens`); err != nil {
		t.Fatal(err)
	}

	archivePath := filepath.Join(t.TempDir(), "legacy-backup.tar.gz")
	snapshotPath := filepath.Join(t.TempDir(), "legacy.sqlite")
	if err := db.Backup(ctx, snapshotPath); err != nil {
		t.Fatal(err)
	}
	var archive bytes.Buffer
	if err := writeArchive(ctx, db, snapshotPath, srcDir, &archive); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(archivePath, archive.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	dstDir := filepath.Join(t.TempDir(), "restored")
	legacyArchive := filepath.Join(t.TempDir(), "without-manifest.tar.gz")
	copyArchiveWithout(t, archivePath, legacyArchive, manifestFileName)
	report, err := restoreFile(t, ctx, legacyArchive, dstDir, false, registry)
	if err != nil || !report.DBRestored {
		t.Fatalf("RestoreArchive: report=%+v err=%v", report, err)
	}
	restoredDB, err := store.Open(ctx, filepath.Join(dstDir, "checkin.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { restoredDB.DB.Close() })
	if id, _, err := restoredDB.MCPTokenAccess(ctx, digest, time.Now()); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("restored legacy MCP token must be unusable, user ID = %v, err = %v", id, err)
	}
}

func TestDiscardCredentialsRevokesTransferOffers(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := storetest.Open(t, filepath.Join(t.TempDir(), "backup.sqlite"))
	owner, err := db.EnsureDevGuest(ctx, 801, "Owner")
	if err != nil {
		t.Fatal(err)
	}
	scope, err := db.ActiveCarScope(ctx, owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	offer, err := db.CreateTransferOffer(ctx, owner.ID, scope.CarID, store.TransferOfferInput{})
	if err != nil {
		t.Fatal(err)
	}
	var before []byte
	if err := db.DB.QueryRowContext(ctx, `SELECT token_hash FROM car_transfer_offers WHERE id = ?`, offer.ID).Scan(&before); err != nil {
		t.Fatal(err)
	}
	if err := discardCredentials(ctx, db); err != nil {
		t.Fatal(err)
	}
	var status string
	var after []byte
	var revokedAt *string
	if err := db.DB.QueryRowContext(ctx, `SELECT status, token_hash, revoked_at FROM car_transfer_offers WHERE id = ?`, offer.ID).Scan(&status, &after, &revokedAt); err != nil {
		t.Fatal(err)
	}
	if status != "revoked" || revokedAt == nil || bytes.Equal(before, after) {
		t.Fatalf("restored offer status=%q revokedAt=%v tokenHashChanged=%v", status, revokedAt, !bytes.Equal(before, after))
	}
	if _, err := db.TransferOfferPreview(ctx, offer.Token); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("restored transfer offer preview err = %v", err)
	}
	buyer, err := db.EnsureDevGuest(ctx, 802, "Buyer")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.AcceptTransferOffer(ctx, buyer.ID, offer.Token); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("restored transfer offer accept err = %v", err)
	}
}

func TestDiscardCredentialsBeforeCarGrantsAndInviteRevocation(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "legacy.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.DB.Close()
	if _, err := db.DB.ExecContext(ctx, `
		CREATE TABLE sessions (token TEXT);
		CREATE TABLE garage_members (revoked_at TEXT);
		INSERT INTO garage_members VALUES (NULL);
		CREATE TABLE beta_invites (code TEXT, redeemed_at TEXT);
		INSERT INTO beta_invites VALUES ('pending', NULL), ('accepted', '2026-01-01');
	`); err != nil {
		t.Fatal(err)
	}
	if err := discardCredentials(ctx, db); err != nil {
		t.Fatal(err)
	}
	var grants, pending, accepted int
	if err := db.DB.QueryRowContext(ctx, `SELECT
		(SELECT COUNT(*) FROM garage_members WHERE revoked_at IS NULL),
		(SELECT COUNT(*) FROM beta_invites WHERE redeemed_at IS NULL),
		(SELECT COUNT(*) FROM beta_invites WHERE redeemed_at IS NOT NULL)`).Scan(&grants, &pending, &accepted); err != nil {
		t.Fatal(err)
	}
	if grants != 0 || pending != 0 || accepted != 1 {
		t.Fatalf("legacy grants=%d pending=%d accepted=%d", grants, pending, accepted)
	}
}

func saveTestRegistry(t *testing.T, dir string) *accountdeletion.Registry {
	t.Helper()
	registry := accountdeletion.NewRegistry()
	if err := registry.Save(filepath.Join(dir, accountdeletion.RegistryName)); err != nil {
		t.Fatal(err)
	}
	return registry
}

func restoreFile(t *testing.T, ctx context.Context, archive, dir string, force bool, registry *accountdeletion.Registry) (RestoreReport, error) {
	t.Helper()
	file, err := os.Open(archive)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	return RestoreArchive(ctx, file, dir, RestoreOptions{Force: force, Registry: registry})
}
