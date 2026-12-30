package main

import (
	"bytes"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/accountdeletion"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"checkin/server/internal/storetest"

	"filippo.io/age"
	"github.com/alexedwards/scs/v2"
)

func TestAccountDeletionSurvivesOlderEncryptedBackup(t *testing.T) {
	t.Parallel()
	env := testEnv{}
	ctx := t.Context()
	live := t.TempDir()
	db := storetest.OpenSQLite(t, filepath.Join(live, "checkin.sqlite"))
	const telegramID = 700185
	const personalData = "account-deletion-personal-canary"
	account, err := db.EnsureUserWithDefaultCar(ctx, telegramID, personalData)
	if err != nil {
		t.Fatal(err)
	}
	car, err := db.ActiveCarScope(ctx, account.ID)
	if err != nil {
		t.Fatal(err)
	}
	other, err := db.EnsureUserWithDefaultCar(ctx, 700186, "Other")
	if err != nil {
		t.Fatal(err)
	}
	otherCar, err := db.ActiveCarScope(ctx, other.ID)
	if err != nil {
		t.Fatal(err)
	}

	upload := filepath.ToSlash(filepath.Join("users", strconv.FormatInt(int64(account.ID), 10), "pending.jpg"))
	diskFile := filepath.Join(live, "uploads", upload)
	if err := os.MkdirAll(filepath.Dir(diskFile), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(diskFile, []byte(personalData), 0600); err != nil {
		t.Fatal(err)
	}
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.DB.ExecContext(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO telegram_chat_state
		(chat_id,user_id,active_car_id,mode,pending_file_path,updated_at)
		VALUES (?,?,?,'pending_photo',?,CURRENT_TIMESTAMP)`, telegramID, account.ID, car.CarID, upload)
	exec(`INSERT INTO car_members (owner_user_id,car_id,member_user_id,created_at)
		VALUES (?,?,?,CURRENT_TIMESTAMP)`, other.ID, otherCar.CarID, account.ID)
	exec(`INSERT INTO product_analytics_events VALUES ('deleted',?,'activity','web',CURRENT_TIMESTAMP)`, account.ID)
	exec(`INSERT INTO product_analytics_events VALUES ('retained',?,'activity','web',CURRENT_TIMESTAMP)`, other.ID)
	exec(`INSERT INTO beta_invites(code,creator_id,request_key,redeemed_by,created_at,redeemed_at)
		VALUES ('used-invite',?,'used',?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`, account.ID, other.ID)
	exec(`INSERT INTO beta_invites(code,creator_id,request_key,created_at)
		VALUES ('active-invite',?,'active',CURRENT_TIMESTAMP)`, account.ID)
	for token, values := range map[string]map[string]any{
		"deleted": {"user.id": int64(account.ID)},
		"pending": {"transfer.telegramID": int64(telegramID)},
		"keep":    {"user.id": int64(other.ID)},
	} {
		data, err := (scs.GobCodec{}).Encode(time.Now().Add(time.Hour), values)
		if err != nil {
			t.Fatal(err)
		}
		exec("INSERT INTO sessions VALUES (?,?,?)", token, data, time.Now().Add(time.Hour).Unix())
	}

	identity, err := age.GenerateHybridIdentity()
	if err != nil {
		t.Fatal(err)
	}
	private := filepath.Join(t.TempDir(), "identity")
	if err := os.WriteFile(private, []byte(identity.String()+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	env["CHECKIN_BACKUP_IDENTITY_FILE"] = private
	env["CHECKIN_BACKUP_RECIPIENTS"] = identity.Recipient().String()

	if err := runAccountDeletion(ctx, db, live, "init", strings.NewReader(""), io.Discard); err != nil {
		t.Fatal(err)
	}
	archive := filepath.Join(t.TempDir(), "before-delete.tar.gz.age")
	if err := createBackup(ctx, archive, live, env.get); err != nil {
		t.Fatal(err)
	}

	// Force removal to fail without relying on OS user privileges.
	if err := os.Remove(diskFile); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(diskFile, 0700); err != nil {
		t.Fatal(err)
	}
	registryPath := filepath.Join(live, accountdeletion.RegistryName)
	stale := filepath.Join(t.TempDir(), accountdeletion.RegistryName)
	beforeConfirmation, err := accountdeletion.Load(registryPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := beforeConfirmation.Save(stale); err != nil {
		t.Fatal(err)
	}
	confirm := func(out io.Writer) error {
		return runAccountDeletion(ctx, db, live, "confirm", strings.NewReader(strconv.Itoa(telegramID)), out)
	}
	var report bytes.Buffer
	if err := confirm(&report); err == nil || !strings.Contains(report.String(), `"filesPending":1`) {
		t.Fatalf("failed file removal was not reported: %s (%v)", &report, err)
	}
	if _, err := db.UserByTelegram(ctx, telegramID); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("deleted account still present: %v", err)
	}
	firstRegistry, err := accountdeletion.Load(registryPath)
	if err != nil {
		t.Fatal(err)
	}
	firstConfirmed := firstRegistry.Entries[firstRegistry.Digest(telegramID)]

	for query, want := range map[string]string{
		"SELECT group_concat(token) FROM sessions":                                 "keep",
		"SELECT group_concat(event_key) FROM product_analytics_events":             "retained",
		"SELECT group_concat(code) FROM beta_invites WHERE creator_id IS NOT NULL": "",
		"SELECT count(*) FROM beta_invites WHERE redeemed_by IS NOT NULL":          "1",
		"SELECT count(*) FROM car_members":                                         "0",
		"SELECT count(*) FROM pragma_foreign_key_check":                            "0",
	} {
		var value string
		if err := db.DB.QueryRowContext(ctx, "SELECT COALESCE(("+query+"),'')").Scan(&value); err != nil || value != want {
			t.Fatalf("%s = %q, want %q (%v)", query, value, want, err)
		}
	}
	invites, err := db.AdminInvites(ctx, 0, 10)
	if err != nil || len(invites) != 1 || invites[0].Creator.TelegramID != 0 ||
		invites[0].Creator.DisplayName != "Аккаунт удалён" || invites[0].RedeemedBy == nil ||
		invites[0].RedeemedBy.TelegramID != 700186 {
		t.Fatalf("admin cannot verify the preserved guest grant: %+v (%v)", invites, err)
	}
	if err := os.Remove(diskFile); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(diskFile, []byte(personalData), 0600); err != nil {
		t.Fatal(err)
	}
	if err := runAccountDeletion(ctx, db, live, "retry", strings.NewReader(""), io.Discard); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(diskFile); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("file survived retry: %v", err)
	}
	if err := confirm(io.Discard); err != nil {
		t.Fatalf("repeat confirmation failed: %v", err)
	}
	secondRegistry, err := accountdeletion.Load(registryPath)
	if err != nil {
		t.Fatal(err)
	}
	secondConfirmed := secondRegistry.Entries[secondRegistry.Digest(telegramID)]
	if !secondConfirmed.After(firstConfirmed) {
		t.Fatalf("repeat confirmation did not advance confirmed_at: %s -> %s", firstConfirmed, secondConfirmed)
	}
	reopened, err := db.EnsureUserWithDefaultCar(ctx, telegramID, "Reopened")
	if err != nil {
		t.Fatalf("deleted account could not sign in again: %v", err)
	}
	if reopened.ID == account.ID {
		t.Fatal("re-registered account reused the deleted user id")
	}
	var cars, expenses int
	if err := db.DB.QueryRowContext(ctx, `
		SELECT (SELECT count(*) FROM cars WHERE user_id = ?1),
		       (SELECT count(*) FROM expenses JOIN cars ON cars.id = expenses.car_id WHERE cars.user_id = ?1)`,
		reopened.ID).Scan(&cars, &expenses); err != nil {
		t.Fatal(err)
	}
	if cars != 1 || expenses != 0 {
		t.Fatalf("re-registered garage is not fresh and empty: cars=%d expenses=%d", cars, expenses)
	}

	target := t.TempDir()
	env["DATA_DIR"] = target
	if err := run(ctx, []string{"restore", archive}, env.get); err == nil {
		t.Fatal("restore without the current registry succeeded")
	}
	if err := run(ctx, []string{"restore", "--deletion-registry", registryPath, archive}, env.get); err != nil {
		t.Fatal(err)
	}
	if err := run(ctx, []string{"restore", "--force", "--deletion-registry", stale, archive}, env.get); err == nil {
		t.Fatal("force restore accepted an older registry")
	}
	data, err := os.ReadFile(filepath.Join(target, "checkin.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(data, []byte(personalData)) {
		t.Fatal("restored compact database retained deleted data")
	}
	restored := storetest.OpenSQLite(t, filepath.Join(target, "checkin.sqlite"))
	if _, err := restored.UserByTelegram(ctx, telegramID); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("backup resurrected account: %v", err)
	}
	if _, err := restored.UserByTelegram(ctx, 700186); err != nil {
		t.Fatalf("restoring removed unrelated account: %v", err)
	}
	if _, err := os.Stat(filepath.Join(target, "uploads", upload)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("backup resurrected file: %v", err)
	}
	if _, err := restored.ApplyAccountDeletions(ctx, nil, filepath.Join(target, "uploads")); err == nil {
		t.Fatal("restored database accepted a missing registry")
	}
}

func TestAccountDeletionConfirmsDADGID(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	live := t.TempDir()
	db := storetest.OpenSQLite(t, filepath.Join(live, "checkin.sqlite"))
	if _, err := db.EnsureDADGUserWithDefaultCar(ctx, "https://id.example", "subject-1", "Удаляемый"); err != nil {
		t.Fatal(err)
	}
	run := func(action, input string) (string, error) {
		var out bytes.Buffer
		err := runAccountDeletion(ctx, db, live, action, strings.NewReader(input), &out)
		return out.String(), err
	}
	if _, err := run("init", ""); err != nil {
		t.Fatal(err)
	}
	for _, input := range []string{"", "0", "subject-1", "dadg:", "dadg:unknown", "dadg:" + strings.Repeat("x", 600)} {
		if _, err := run("confirm", input); err == nil {
			t.Errorf("%.20q was accepted", input)
		}
	}
	registry, err := accountdeletion.Load(filepath.Join(live, accountdeletion.RegistryName))
	if err != nil || len(registry.Entries) != 0 {
		t.Fatalf("rejected input reached the registry: %v", err)
	}
	if out, err := run("confirm", "dadg:subject-1\n"); err != nil || !strings.Contains(out, `"accountsRemoved":1`) {
		t.Fatalf("deletion = %s, %v", out, err)
	}
}

func TestAccountDeletionAllowsReturnAndProtectsNewerBackup(t *testing.T) {
	t.Parallel()
	env := testEnv{}
	ctx := t.Context()
	live := t.TempDir()
	db := storetest.OpenSQLite(t, filepath.Join(live, "checkin.sqlite"))
	const telegramID = 700190
	const adminID = 700191
	const oldCanary = "old-account-photo-canary"
	const newCanary = "returned-account-photo-canary"
	writeUpload := func(t *testing.T, rel, content string) {
		t.Helper()
		path := filepath.Join(live, "uploads", filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	account, err := db.EnsureUserWithDefaultCar(ctx, telegramID, "Old account")
	if err != nil {
		t.Fatal(err)
	}
	scope, err := db.ActiveCarScope(ctx, account.ID)
	if err != nil {
		t.Fatal(err)
	}
	oldRel := "users/" + strconv.FormatInt(int64(account.ID), 10) + "/cars/" + strconv.FormatInt(int64(scope.CarID), 10) + "/car-old.jpg"
	writeUpload(t, oldRel, oldCanary)
	contentType := "image/jpeg"
	if _, _, err := db.ForCar(scope).ReplacePhoto(ctx, &oldRel, &contentType); err != nil {
		t.Fatal(err)
	}
	admin, err := db.EnsureUserWithDefaultCar(ctx, adminID, "Admin")
	if err != nil {
		t.Fatal(err)
	}
	invites, err := store.NewInvitations(db, adminID, "checkin_bot")
	if err != nil {
		t.Fatal(err)
	}

	identity, err := age.GenerateHybridIdentity()
	if err != nil {
		t.Fatal(err)
	}
	private := filepath.Join(t.TempDir(), "identity")
	if err := os.WriteFile(private, []byte(identity.String()+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	env["CHECKIN_BACKUP_IDENTITY_FILE"] = private
	env["CHECKIN_BACKUP_RECIPIENTS"] = identity.Recipient().String()

	if err := runAccountDeletion(ctx, db, live, "init", strings.NewReader(""), io.Discard); err != nil {
		t.Fatal(err)
	}
	registryPath := filepath.Join(live, accountdeletion.RegistryName)
	confirm := func(out io.Writer) error {
		return runAccountDeletion(ctx, db, live, "confirm", strings.NewReader(strconv.Itoa(telegramID)), out)
	}
	var firstReport bytes.Buffer
	if err := confirm(&firstReport); err != nil {
		t.Fatalf("first deletion failed: %v (%s)", err, &firstReport)
	}
	firstRegistry, err := accountdeletion.Load(registryPath)
	if err != nil {
		t.Fatal(err)
	}
	firstConfirmed := firstRegistry.Entries[firstRegistry.Digest(telegramID)]
	if _, err := db.UserByTelegram(ctx, telegramID); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("deleted account still present: %v", err)
	}
	if _, err := os.Stat(filepath.Join(live, "uploads", filepath.FromSlash(oldRel))); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("deleted account photo survived: %v", err)
	}

	time.Sleep(2 * time.Millisecond)
	invite, err := invites.Create(ctx, admin.ID, "return")
	if err != nil {
		t.Fatal(err)
	}
	_, code, ok := strings.Cut(invite.URL, "?start=inv_")
	if !ok {
		t.Fatalf("missing invite code in %q", invite.URL)
	}
	reopened, err := db.AdmitTelegramUser(ctx, telegramID, "Returned", code)
	if err != nil {
		t.Fatalf("deleted account could not register again with an invite: %v", err)
	}
	if reopened.ID == account.ID {
		t.Fatal("re-registered account reused the deleted user id")
	}
	var cars, expenses int
	if err := db.DB.QueryRowContext(ctx, `
		SELECT (SELECT count(*) FROM cars WHERE user_id = ?1),
		       (SELECT count(*) FROM expenses JOIN cars ON cars.id = expenses.car_id WHERE cars.user_id = ?1)`,
		reopened.ID).Scan(&cars, &expenses); err != nil {
		t.Fatal(err)
	}
	if cars != 1 || expenses != 0 {
		t.Fatalf("re-registered garage is not fresh and empty: cars=%d expenses=%d", cars, expenses)
	}
	newScope, err := db.ActiveCarScope(ctx, reopened.ID)
	if err != nil {
		t.Fatal(err)
	}
	newRel := "users/" + strconv.FormatInt(int64(reopened.ID), 10) + "/cars/" + strconv.FormatInt(int64(newScope.CarID), 10) + "/car-new.jpg"
	writeUpload(t, newRel, newCanary)
	if _, _, err := db.ForCar(newScope).ReplacePhoto(ctx, &newRel, &contentType); err != nil {
		t.Fatal(err)
	}
	if _, _, err := db.ForCar(newScope).CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: "2026-12-16", Category: domain.Fuel, Amount: 123400, Source: domain.Manual,
	}, "", nil); err != nil {
		t.Fatal(err)
	}

	newerArchive := filepath.Join(t.TempDir(), "after-return.tar.gz.age")
	if err := createBackup(ctx, newerArchive, live, env.get); err != nil {
		t.Fatal(err)
	}
	keptTarget := t.TempDir()
	env["DATA_DIR"] = keptTarget
	if err := run(ctx, []string{"restore", "--deletion-registry", registryPath, newerArchive}, env.get); err != nil {
		t.Fatalf("restore newer backup rejected returning account: %v", err)
	}
	restoredNew := storetest.OpenSQLite(t, filepath.Join(keptTarget, "checkin.sqlite"))
	kept, err := restoredNew.UserByTelegram(ctx, telegramID)
	if err != nil {
		t.Fatalf("newer backup lost the returned account: %v", err)
	}
	if kept.ID != reopened.ID || kept.DisplayName != "Returned" {
		t.Fatalf("returned account changed after restore: %+v", kept)
	}
	var restoredExpenses int
	if err := restoredNew.DB.QueryRowContext(ctx, `
		SELECT count(*) FROM expenses JOIN cars ON cars.id = expenses.car_id WHERE cars.user_id = ?`, kept.ID).Scan(&restoredExpenses); err != nil {
		t.Fatal(err)
	}
	if restoredExpenses != 1 {
		t.Fatalf("newer backup lost returned account data: expenses=%d", restoredExpenses)
	}
	gotPhoto, err := os.ReadFile(filepath.Join(keptTarget, "uploads", filepath.FromSlash(newRel)))
	if err != nil || string(gotPhoto) != newCanary {
		t.Fatalf("newer backup lost returned account photo: %q (%v)", gotPhoto, err)
	}
	if err := restoredNew.DB.Close(); err != nil {
		t.Fatal(err)
	}

	var secondReport bytes.Buffer
	if err := confirm(&secondReport); err != nil {
		t.Fatalf("repeated deletion failed: %v (%s)", err, &secondReport)
	}
	secondRegistry, err := accountdeletion.Load(registryPath)
	if err != nil {
		t.Fatal(err)
	}
	secondConfirmed := secondRegistry.Entries[secondRegistry.Digest(telegramID)]
	if !secondConfirmed.After(firstConfirmed) {
		t.Fatalf("repeated deletion did not advance confirmed_at: %s -> %s", firstConfirmed, secondConfirmed)
	}
	if _, err := db.UserByTelegram(ctx, telegramID); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("re-deleted account still present: %v", err)
	}
	if _, err := os.Stat(filepath.Join(live, "uploads", filepath.FromSlash(newRel))); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("re-deleted account photo survived: %v", err)
	}
	env["DATA_DIR"] = keptTarget
	if err := run(ctx, []string{"restore", "--force", "--deletion-registry", registryPath, newerArchive}, env.get); err != nil {
		t.Fatalf("force restore with advanced deletion registry failed: %v", err)
	}
	restoredPurged := storetest.OpenSQLite(t, filepath.Join(keptTarget, "checkin.sqlite"))
	if _, err := restoredPurged.UserByTelegram(ctx, telegramID); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("repeated deletion resurrected the second account: %v", err)
	}
	if _, err := os.Stat(filepath.Join(keptTarget, "uploads", filepath.FromSlash(newRel))); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("repeated deletion resurrected the second account photo: %v", err)
	}
}

func TestDeleteUnclaimedLegacyGarageDuringRestore(t *testing.T) {
	t.Parallel()
	env := testEnv{}
	ctx := t.Context()
	live := t.TempDir()
	db := storetest.OpenSQLite(t, filepath.Join(live, "checkin.sqlite"))
	const telegramID = 700185
	if _, err := db.DB.ExecContext(ctx, `
		INSERT INTO users (id,created_at,updated_at) VALUES (1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
		INSERT INTO cars (id,user_id,name,created_at,updated_at) VALUES (1,1,'Legacy garage',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
	`); err != nil {
		t.Fatal(err)
	}
	if err := runAccountDeletion(ctx, db, live, "init", strings.NewReader(""), io.Discard); err != nil {
		t.Fatal(err)
	}
	confirm := func() error {
		return runAccountDeletion(ctx, db, live, "confirm", strings.NewReader(strconv.Itoa(telegramID)), io.Discard)
	}
	if err := confirm(); err == nil || !strings.Contains(err.Error(), "unclaimed legacy garage") {
		t.Fatalf("confirmation accepted an unknown legacy owner: %v", err)
	}
	registryPath := filepath.Join(live, accountdeletion.RegistryName)
	registry, err := accountdeletion.Load(registryPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(registry.Entries) != 0 {
		t.Fatal("failed confirmation changed the deletion registry")
	}

	identity, err := age.GenerateHybridIdentity()
	if err != nil {
		t.Fatal(err)
	}
	private := filepath.Join(t.TempDir(), "identity")
	if err := os.WriteFile(private, []byte(identity.String()+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	env["CHECKIN_BACKUP_IDENTITY_FILE"] = private
	env["CHECKIN_BACKUP_RECIPIENTS"] = identity.Recipient().String()

	archive := filepath.Join(t.TempDir(), "unclaimed.tar.gz.age")
	if err := createBackup(ctx, archive, live, env.get); err != nil {
		t.Fatal(err)
	}

	if err := db.ClaimBootstrapOwner(ctx, telegramID); err != nil {
		t.Fatal(err)
	}
	if err := confirm(); err != nil {
		t.Fatal(err)
	}
	target := t.TempDir()
	env["DATA_DIR"] = target
	if err := run(ctx, []string{"restore", "--deletion-registry", registryPath, archive}, env.get); err == nil ||
		!strings.Contains(err.Error(), "unclaimed legacy garage") {
		t.Fatalf("restore accepted an unknown legacy owner: %v", err)
	}
	targetDB := filepath.Join(target, "checkin.sqlite")
	if _, err := os.Stat(targetDB); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("restore published the unclaimed database: %v", err)
	}
	if err := run(ctx, []string{"restore", "--deletion-registry", registryPath, "--legacy-owner", strconv.Itoa(telegramID), archive}, env.get); err != nil {
		t.Fatal(err)
	}
	restored := storetest.OpenSQLite(t, targetDB)
	var users, cars int
	err = restored.DB.QueryRowContext(ctx, "SELECT (SELECT count(*) FROM users), (SELECT count(*) FROM cars)").Scan(&users, &cars)
	if err != nil || users != 0 || cars != 0 {
		t.Fatalf("restore resurrected the deleted legacy garage: %d users, %d cars (%v)", users, cars, err)
	}
}
