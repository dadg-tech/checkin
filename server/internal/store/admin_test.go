package store

import (
	"errors"
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

func TestAdminInviteMigration(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 30)
	migrationExec(t, db, `
		INSERT INTO users (id, telegram_id, display_name, created_at, updated_at) VALUES
			(1, 101, 'Кирилл', '2026-01-01', '2026-01-01'),
			(2, 102, 'Анна', '2026-01-02', '2026-01-02');
		INSERT INTO beta_invites (code, creator_id, request_key, created_at, redeemed_by, redeemed_at) VALUES
			(?1, 1, 'first', '2026-01-01', 2, '2026-01-02'),
			(?2, 1, 'second', '2026-12-01T00:00:00Z', NULL, NULL);`, linkDigest("used"), linkDigest("active"))
	if _, err := provider.UpTo(ctx, 31); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.DownTo(ctx, 30); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, 31); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	invites, err := db.AdminInvites(ctx, 1, 1)
	if err != nil || len(invites) != 1 || invites[0].ID != 1 || invites[0].RedeemedBy == nil ||
		invites[0].RedeemedBy.DisplayName != "Анна" || invites[0].RedeemedAt == nil || *invites[0].RedeemedAt != "2026-01-02" {
		t.Fatalf("used invite after migration = %+v, %v", invites, err)
	}
	if _, err := db.AdmitTelegramUser(ctx, 103, "", "used"); !errors.Is(err, ErrInviteInvalid) {
		t.Fatalf("reused invitation after upgrade: %v", err)
	}
	if err := db.RevokeInvite(ctx, 2); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.DownTo(ctx, 30); err == nil || !strings.Contains(err.Error(), "cannot_restore_revoked_invites") {
		t.Fatalf("downgrade would reactivate revoked invitations: %v", err)
	}
	if _, err := db.AdmitTelegramUser(ctx, 103, "", "active"); !errors.Is(err, ErrInviteInvalid) {
		t.Fatalf("revoked link accepted after failed downgrade: %v", err)
	}
}

func TestLinkDigestMigrationRetiresLegacyInvites(t *testing.T) {
	t.Parallel()
	db, provider := migrationDB(t, 70)
	owner := migrationCar(t, db, 101)
	migrationExec(t, db, `
		INSERT INTO beta_invites (id, code, creator_id, request_key, created_at)
		VALUES (1, 'legacy-beta', ?1, 'beta', '2026-12-01T00:00:00Z');
		INSERT INTO garage_member_invites (id, owner_user_id, car_id, code, request_key, created_at)
		VALUES (1, ?1, ?2, 'legacy-family', 'family', '2026-12-01T00:00:00Z')`, owner.scope.UserID, owner.scope.CarID)
	ctx := t.Context()
	if _, err := provider.UpTo(ctx, 71); err != nil {
		t.Fatal(err)
	}
	for _, table := range []string{"beta_invites", "garage_member_invites"} {
		if retired := migrationValue[bool](t, db, "SELECT code = 'retired:1' AND revoked_at IS NOT NULL FROM "+table+" WHERE id = 1"); !retired {
			t.Fatalf("legacy invite in %s was not retired", table)
		}
	}
	if _, err := db.AdmitTelegramUser(ctx, 102, "", "legacy-beta"); !errors.Is(err, ErrInviteInvalid) {
		t.Fatalf("legacy beta invite was accepted: %v", err)
	}
	if _, err := db.AdmitGarageMember(ctx, 102, "", "legacy-family"); !errors.Is(err, ErrInviteInvalid) {
		t.Fatalf("legacy family invite was accepted: %v", err)
	}
}

func TestInviteRetryDoesNotReissueLegacyCode(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 101)
	migrationExec(t, db, `INSERT INTO beta_invites (code, creator_id, request_key, created_at)
		VALUES ('retired:1', ?, 'second', '2026-12-01T00:00:00Z')`, car.scope.UserID)
	svc, err := NewInvitations(db, 101, "garage_bot")
	if err != nil {
		t.Fatal(err)
	}
	retry, err := svc.Create(ctx, car.scope.UserID, "second")
	if !errors.Is(err, ErrInviteRevoked) || retry.URL != "" {
		t.Fatalf("retry after migration = %+v, %v", retry, err)
	}
}

func TestRevokeAndRedeemInviteRace(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	user, err := db.EnsureUserWithDefaultCar(ctx, 101, "")
	if err != nil {
		t.Fatal(err)
	}
	svc, err := NewInvitations(db, 101, "garage_bot")
	if err != nil {
		t.Fatal(err)
	}
	invite, err := svc.Create(ctx, user.ID, "key")
	if err != nil {
		t.Fatal(err)
	}
	_, code, _ := strings.Cut(invite.URL, "?start=inv_")
	admitted := make(chan error, 1)
	go func() {
		_, err := db.AdmitTelegramUser(ctx, 102, "", code)
		admitted <- err
	}()
	revokeErr, admitErr := db.RevokeInvite(ctx, invite.ID), <-admitted
	switch {
	case revokeErr == nil && errors.Is(admitErr, ErrInviteInvalid):
		if _, err := db.AdmitTelegramUser(ctx, 102, "", ""); !errors.Is(err, ErrBetaClosed) {
			t.Fatalf("failed redemption created an account: %v", err)
		}
	case admitErr == nil && errors.Is(revokeErr, ErrInviteRedeemed):
	default:
		t.Fatalf("revoke = %v, redeem = %v", revokeErr, admitErr)
	}
	if err := db.RevokeInvite(ctx, invite.ID); !errors.Is(err, revokeErr) {
		t.Fatalf("repeat revoke = %v, want %v", err, revokeErr)
	}
	if err := db.RevokeInvite(ctx, invite.ID+1); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing invite = %v", err)
	}
}

func TestAdminUserSearchAndPlan(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	for i, name := range []string{"Пётр", "Анна", "Семён", "Иван"} {
		if _, err := db.EnsureUserWithDefaultCar(ctx, int64(1000+i), name); err != nil {
			t.Fatal(err)
		}
	}
	migrationExec(t, db, `INSERT INTO users (display_name, created_at, updated_at) VALUES ('Фёдор', 'x', 'x')`)
	users, err := db.AdminUsers(ctx, " Ё ", 1, 1)
	if err != nil || len(users) != 1 || users[0].DisplayName != "Пётр" {
		t.Fatalf("offset after filtering = %+v, %v", users, err)
	}
	id := users[0].ID
	if err := db.SetWhitelist(ctx, 0, true, nil); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing account = %v", err)
	}
	if err := db.SetWhitelist(ctx, id, true, nil); err != nil {
		t.Fatal(err)
	}
	summary, err := db.AdminSummary(ctx)
	if err != nil || summary.Users != 4 || summary.ClubMembers != 1 || summary.ReadOnlyUsers != 3 {
		t.Fatalf("summary = %+v, %v", summary, err)
	}
	if _, err = db.CreateCar(ctx, id, "Second"); err != nil {
		t.Fatal(err)
	}
	if err = db.SetWhitelist(ctx, id, false, nil); err != nil {
		t.Fatal(err)
	}
	user, err := db.User(ctx, id)
	if err != nil || user.Access.Status != domain.AccessReadOnly || user.ActiveCarCount != 2 || user.CarLimit != 0 {
		t.Fatalf("whitelist removal = %+v %v", user, err)
	}
	if _, err = db.CreateCar(ctx, id, "Third"); !errors.Is(err, ErrCarLimit) {
		t.Fatalf("read-only quota = %v", err)
	}
}

func TestEnvWhitelistDecoupledFromDatabase(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	db.SetOwnerTelegramID(1)
	if _, err := db.EnsureUserWithDefaultCar(ctx, 1, ""); err != nil {
		t.Fatal(err)
	}
	const envID = 5050
	const invitedEnvID = 6060
	db.SetWhitelistTelegramIDs([]int64{envID, invitedEnvID})
	if _, err := db.EnsureUserWithDefaultCar(ctx, envID, ""); err != nil {
		t.Fatal(err)
	}

	invites, err := NewInvitations(db, 1, "garage_bot")
	if err != nil {
		t.Fatal(err)
	}
	owner, err := db.UserByTelegram(ctx, 1)
	if err != nil {
		t.Fatal(err)
	}
	issued, err := invites.Create(ctx, owner.ID, "invite-for-6060")
	if err != nil {
		t.Fatal(err)
	}
	_, betaCode, _ := strings.Cut(issued.URL, "?start=inv_")
	if _, err := db.AdmitTelegramUser(ctx, invitedEnvID, "Гость", betaCode); err != nil {
		t.Fatal(err)
	}

	var rawFlag int
	if err := db.DB.QueryRowContext(ctx, `SELECT whitelisted FROM users WHERE telegram_id = ?`, envID).Scan(&rawFlag); err != nil || rawFlag != 0 {
		t.Fatalf("SQLite whitelisted = %d, err = %v", rawFlag, err)
	}

	envUser, err := db.UserByTelegram(ctx, envID)
	if err != nil {
		t.Fatal(err)
	}
	if !envUser.Whitelisted || !db.IsWhitelistLocked(envID) || envUser.Access.Status != domain.AccessClubMember || envUser.Access.Source != domain.AccessSourceWhitelist || envUser.CarLimit != domain.ClubCarLimit {
		t.Fatalf("env whitelisted user = %+v", envUser)
	}
	quotaStatus, err := invites.Status(ctx, envUser.ID)
	if err != nil || quotaStatus.Quota == nil || *quotaStatus.Quota != 0 || quotaStatus.Remaining == nil || *quotaStatus.Remaining != 0 {
		t.Fatalf("env whitelisted quota = %+v, err = %v", quotaStatus, err)
	}

	car, err := db.ActiveCarScope(ctx, envUser.ID)
	if err != nil {
		t.Fatal(err)
	}
	famInvite, _, err := db.CreateFamilyInvite(ctx, envUser.ID, car.CarID, "family:env")
	if err != nil {
		t.Fatal(err)
	}
	editor, err := db.AdmitGarageMember(ctx, 7070, "Редактор", famInvite.code)
	if err != nil {
		t.Fatal(err)
	}
	editorCars, err := db.Cars(ctx, editor.ID)
	if err != nil || len(editorCars) != 1 || !editorCars[0].WritesAllowed {
		t.Fatalf("family cars while owner env-whitelisted = %+v, err = %v", editorCars, err)
	}

	adminUsers, err := db.AdminUsers(ctx, "5050", 0, 10)
	if err != nil || len(adminUsers) != 1 || !adminUsers[0].Whitelisted || adminUsers[0].AccessStatus != domain.AccessClubMember || adminUsers[0].AccessSource != domain.AccessSourceWhitelist {
		t.Fatalf("admin users = %+v, err = %v", adminUsers, err)
	}
	summary, err := db.AdminSummary(ctx)
	if err != nil || summary.Users != 4 || summary.ClubMembers != 3 || summary.InvitedGuests != 0 || summary.ReadOnlyUsers != 1 {
		t.Fatalf("summary with env whitelist = %+v, err = %v", summary, err)
	}

	// Removing both IDs from env whitelist must immediately revoke env-based club status.
	db.SetWhitelistTelegramIDs(nil)

	if db.IsWhitelistLocked(envID) {
		t.Fatal("removed env ID remained locked")
	}
	reverted, err := db.User(ctx, envUser.ID)
	if err != nil || reverted.Whitelisted || reverted.Access.Status != domain.AccessReadOnly || reverted.Access.Source != domain.AccessSourceNone {
		t.Fatalf("reverted user = %+v, err = %v", reverted, err)
	}
	invitedReverted, err := db.UserByTelegram(ctx, invitedEnvID)
	if err != nil || invitedReverted.Whitelisted || invitedReverted.Access.Status != domain.AccessInvitedGuest || invitedReverted.Access.Source != domain.AccessSourceInvite {
		t.Fatalf("invited user after env removal = %+v, err = %v", invitedReverted, err)
	}
	quotaAfter, err := invites.Status(ctx, envUser.ID)
	if err != nil || quotaAfter.Quota == nil || *quotaAfter.Quota != 0 || quotaAfter.Remaining == nil || *quotaAfter.Remaining != 0 {
		t.Fatalf("quota after env removal = %+v, err = %v", quotaAfter, err)
	}
	editorCars, err = db.Cars(ctx, editor.ID)
	if err != nil || len(editorCars) != 1 || editorCars[0].WritesAllowed {
		t.Fatalf("family cars after owner env removal = %+v, err = %v", editorCars, err)
	}
	adminUsers, err = db.AdminUsers(ctx, "5050", 0, 10)
	if err != nil || len(adminUsers) != 1 || adminUsers[0].Whitelisted || adminUsers[0].AccessStatus != domain.AccessReadOnly || adminUsers[0].AccessSource != domain.AccessSourceNone {
		t.Fatalf("admin users after env removal = %+v, err = %v", adminUsers, err)
	}
	summary, err = db.AdminSummary(ctx)
	if err != nil || summary.Users != 4 || summary.ClubMembers != 1 || summary.InvitedGuests != 1 || summary.ReadOnlyUsers != 2 {
		t.Fatalf("summary after env removal = %+v, err = %v", summary, err)
	}

	// Manual DB whitelist remains independent from env whitelist changes.
	note := "ручной доступ"
	if err := db.SetWhitelist(ctx, envUser.ID, true, &note); err != nil {
		t.Fatal(err)
	}
	db.SetWhitelistTelegramIDs([]int64{9999})
	db.SetWhitelistTelegramIDs(nil)
	manual, err := db.User(ctx, envUser.ID)
	if err != nil || !manual.Whitelisted || manual.WhitelistNote != note || manual.Access.Status != domain.AccessClubMember || manual.Access.Source != domain.AccessSourceWhitelist {
		t.Fatalf("manual whitelist lost = %+v, err = %v", manual, err)
	}
}

func TestAdminHistoryGuestWithConfiguredWhitelist(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	ctx := t.Context()
	user, err := db.EnsureUserWithDefaultCar(ctx, 818181, "Покупатель")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, "UPDATE users SET history_guest_at = ? WHERE id = ?", domain.Timestamp(), user.ID); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		ids    []int64
		status domain.AccessStatus
		guests int
	}{
		{[]int64{user.TelegramID}, domain.AccessClubMember, 0},
		{nil, domain.AccessInvitedGuest, 1},
	} {
		db.SetWhitelistTelegramIDs(tc.ids)
		rows, err := db.AdminUsers(ctx, "Покупатель", 0, 20)
		if err != nil || len(rows) != 1 || rows[0].AccessStatus != tc.status {
			t.Fatalf("members = %+v, err = %v", rows, err)
		}
		summary, err := db.AdminSummary(ctx)
		if err != nil || summary.InvitedGuests != tc.guests || summary.ReadOnlyUsers != 0 {
			t.Fatalf("summary = %+v, err = %v", summary, err)
		}
	}
}
