package store

import (
	"database/sql"
	"errors"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"checkin/server/internal/domain"
	"github.com/jackc/pgx/v5"
	"github.com/pressly/goose/v3"
)

func migrationDB(t *testing.T, version int64) (*Store, *goose.Provider) {
	t.Helper()
	if version < SquashedBaselineVersion {
		t.Skipf("historical migration %d squashed into baseline %d", version, SquashedBaselineVersion)
	}
	db := openStoreForCarTest(t)
	files, dialect, err := db.migrationFSAndDialect()
	if err != nil {
		t.Fatal(err)
	}
	provider, err := goose.NewProvider(dialect, db.DB, files)
	if err != nil {
		t.Fatal(err)
	}
	return db, provider
}

func migrationCar(t *testing.T, db *Store, telegramID int64) *CarStore {
	t.Helper()
	user := migrationValue[domain.UserID](t, db, `INSERT INTO users (telegram_id, created_at, updated_at)
		VALUES (?, '2026-01-01', '2026-01-01') RETURNING id`, telegramID)
	car := migrationValue[domain.CarID](t, db, `INSERT INTO cars (user_id, name, created_at, updated_at)
		VALUES (?, 'Авто', '2026-01-01', '2026-01-01') RETURNING id`, user)
	return db.ForCar(domain.CarScope{UserID: user, CarID: car})
}

func migrationExec(t *testing.T, db *Store, query string, args ...any) {
	t.Helper()
	if db.IsPostgres() && len(args) > 0 && strings.Contains(strings.TrimSuffix(strings.TrimSpace(query), ";"), ";") {
		args = append([]any{pgx.QueryExecModeSimpleProtocol}, args...)
	}
	if _, err := db.DB.ExecContext(t.Context(), query, args...); err != nil {
		t.Fatal(err)
	}
}

func migrationValue[T any](t *testing.T, db *Store, query string, args ...any) T {
	t.Helper()
	var value T
	if err := db.DB.QueryRowContext(t.Context(), query, args...).Scan(&value); err != nil {
		t.Fatal(err)
	}
	return value
}

func assertMigrationForeignKeys(t *testing.T, db *Store) {
	t.Helper()
	if err := db.CheckForeignKeys(t.Context()); err != nil {
		t.Fatalf("foreign key check failed: %v", err)
	}
}

func assertBothTireSets(t *testing.T, db *Store, carID domain.CarID) {
	t.Helper()
	for _, season := range []string{"summer", "winter"} {
		if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM tire_sets WHERE car_id = ? AND season = ?", carID, season); count != 1 {
			t.Fatalf("car %d %s tire sets = %d", carID, season, count)
		}
	}
}

func migrationActiveCar(t *testing.T, db *Store, userID domain.UserID) domain.CarScope {
	t.Helper()
	scope, err := db.ActiveCarScope(t.Context(), userID)
	if err != nil {
		t.Fatal(err)
	}
	return scope
}

func TestSquashedBaselineMigrationIdempotent(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	if err := db.Migrate(ctx); err != nil {
		t.Fatalf("repeat migrate failed: %v", err)
	}
	version := migrationValue[int64](t, db, "SELECT MAX(version_id) FROM goose_db_version WHERE is_applied IS TRUE")
	if version < SquashedBaselineVersion {
		t.Fatalf("version = %d, want >= %d", version, SquashedBaselineVersion)
	}
	assertMigrationForeignKeys(t, db)
}

func TestLegacySQLitePreV060Rejected(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "legacy.sqlite")
	db, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	migrationExec(t, db, `
		CREATE TABLE goose_db_version (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			version_id INTEGER NOT NULL,
			is_applied INTEGER NOT NULL,
			tstamp TIMESTAMP DEFAULT (datetime('now'))
		);
		INSERT INTO goose_db_version(version_id, is_applied) VALUES (0, 1), (109, 1);`)
	err = db.Migrate(ctx)
	if err == nil || !strings.Contains(err.Error(), "v0.6.0") {
		t.Fatalf("expected pre-v0.6.0 upgrade error, got %v", err)
	}
}

func TestWorkOrderConfirmsPendingPaymentWithServiceHistory(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 101)
	ctx := WithActor(t.Context(), car.scope.UserID)
	carID := car.scope.CarID
	migrationExec(t, db, `
		INSERT INTO expenses(id, car_id, entry_date, category, amount_kopecks, created_at, updated_at)
		VALUES (11, ?1, '2026-02-01', 'service', 120000, '', ''), (12, ?1, '2026-03-01', 'service', 350000, '', '')`, carID)
	migrationExec(t, db, `
		INSERT INTO service_logs(car_id, kind, title, done_date, expense_id, amount_kopecks, created_at, updated_at)
		VALUES (?, 'service', 'Диагностика', '2026-02-01', 11, 120000, '', '')`, carID)
	migrationExec(t, db, `INSERT INTO telegram_intake_batches(car_id, chat_id, expense_id, created_at)
		VALUES (?, 101, 12, '2026-03-01')`, carID)
	estimate, _, err := car.SaveEstimate(ctx, SaveEstimateInput{Text: "ТО 3300"}, "quote")
	if err != nil {
		t.Fatal(err)
	}
	order, _, err := car.CommitWorkOrder(ctx, WorkOrderInput{
		ExpenseID: 12, PaidDate: "2026-03-01", PaidKopecks: 350000, EstimateID: &estimate.ID,
		Works: []WorkOrderLine{{Title: "Замена масла"}, {Title: "Замена фильтра"}},
	}, "visit", "2026-03-01")
	if err != nil || len(order.LogIDs) != 2 {
		t.Fatalf("visit after upgrade: %+v, %v", order, err)
	}
	if count := migrationValue[int](t, db, `
		SELECT COUNT(*) FROM service_log_payments p
		JOIN work_orders w USING (car_id, expense_id)
		JOIN telegram_intake_batches b USING (car_id, expense_id)
		WHERE w.estimate_id = ? AND p.expense_id = 12 AND b.confirmed_visit = 1`, estimate.ID); count != 2 {
		t.Fatalf("jobs sharing the confirmed payment = %d", count)
	}
	assertMigrationForeignKeys(t, db)
	logs, err := car.ServiceLogs(ctx)
	if err != nil || len(logs) != 3 || logs[2].Title != "Диагностика" || logs[2].ExpenseID == nil || *logs[2].ExpenseID != 11 {
		t.Fatalf("legacy payment after confirmed visit: %+v, %v", logs, err)
	}
}

func TestGarageLifecycleAndQuota(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	user, err := db.EnsureDevGuest(ctx, 101, "First")
	if err != nil || user.Access.Status != domain.AccessInvitedGuest || user.CarLimit != 1 || user.ActiveCarCount != 1 {
		t.Fatalf("new account = %+v, error = %v", user, err)
	}
	scope := migrationActiveCar(t, db, user.ID)
	assertBothTireSets(t, db, scope.CarID)
	if err := db.GrantWhitelist(ctx, 202); err != nil {
		t.Fatal(err)
	}
	other, err := db.EnsureUserWithDefaultCar(ctx, 202, "Second")
	if err != nil || other.CarLimit != 5 || other.Access.Status != domain.AccessClubMember || other.ActiveCarCount != 1 {
		t.Fatalf("pre-provisioned whitelist account = %+v, error = %v", other, err)
	}
	if _, err = db.CreateCar(ctx, user.ID, "Extra"); !errors.Is(err, ErrCarLimit) {
		t.Fatalf("over quota create = %v", err)
	}
	if _, err = db.DeleteCar(ctx, user.ID, scope.CarID); !errors.Is(err, ErrCarNotArchived) {
		t.Fatalf("active car delete = %v", err)
	}
	if err = db.ArchiveCar(ctx, other.ID, scope.CarID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign car archive = %v", err)
	}
	if err = db.UnarchiveCar(ctx, other.ID, scope.CarID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign car unarchive = %v", err)
	}
	if _, err = db.DeleteCar(ctx, other.ID, scope.CarID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign car delete = %v", err)
	}
	if err = db.ArchiveCar(ctx, user.ID, scope.CarID); err != nil {
		t.Fatal(err)
	}
	user, err = db.EnsureUserWithDefaultCar(ctx, 101, "Renamed")
	if err != nil || user.ActiveCarCount != 0 || user.DisplayName != "Renamed" {
		t.Fatalf("repeat login with zero active cars = %+v, error = %v", user, err)
	}
	if _, err = db.ActiveCarScope(ctx, user.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("archived car selected as active = %v", err)
	}
	if _, err = db.CarScope(ctx, user.ID, scope.CarID); err != nil {
		t.Fatalf("owner unable to look up archived car: %v", err)
	}
	car, err := db.CreateCar(ctx, user.ID, "New")
	if err != nil {
		t.Fatal(err)
	}
	assertBothTireSets(t, db, car.ID)
	cars, err := db.Cars(ctx, user.ID)
	if err != nil || len(cars) != 2 || cars[0].ID != car.ID || cars[0].ArchivedAt != nil || cars[1].ID != scope.CarID || cars[1].ArchivedAt == nil {
		t.Fatalf("cars ordered active then archived = %+v, error = %v", cars, err)
	}
	if err = db.UnarchiveCar(ctx, user.ID, scope.CarID); !errors.Is(err, ErrCarLimit) {
		t.Fatalf("over quota unarchive = %v", err)
	}
	if err = db.ArchiveCar(ctx, user.ID, car.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = db.DeleteCar(ctx, user.ID, car.ID); err != nil {
		t.Fatal(err)
	}
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM tire_sets WHERE car_id = ?", car.ID); count != 0 {
		t.Fatalf("deleted car kept %d tire sets", count)
	}
	replacement, err := db.CreateCar(ctx, user.ID, "Replacement")
	if err != nil || replacement.ID <= car.ID {
		t.Fatalf("replacement car reused deleted scope: %+v, error = %v", replacement, err)
	}
	assertBothTireSets(t, db, replacement.ID)
	if err = db.GrantWhitelist(ctx, user.TelegramID); err != nil {
		t.Fatal(err)
	}
	if err = db.UnarchiveCar(ctx, user.ID, scope.CarID); err != nil {
		t.Fatal(err)
	}
	if active := migrationActiveCar(t, db, user.ID); active != scope {
		t.Fatalf("first active scope = %+v", active)
	}
	if scopes, err := db.ActiveCarScopes(ctx); err != nil || len(scopes) != 3 {
		t.Fatalf("active scopes = %+v, error = %v", scopes, err)
	}
}

func TestGarageQuotaAcrossConcurrentConnections(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	other, err := Open(ctx, db.Target())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = other.Close() })
	user, err := db.EnsureDevGuest(ctx, 101, "First")
	if err != nil {
		t.Fatal(err)
	}
	scope := migrationActiveCar(t, db, user.ID)
	if err := db.ArchiveCar(ctx, user.ID, scope.CarID); err != nil {
		t.Fatal(err)
	}

	start := make(chan struct{})
	results := make(chan error, 2)
	go func() {
		<-start
		_, err := db.CreateCar(ctx, user.ID, "New")
		results <- err
	}()
	go func() {
		<-start
		results <- other.UnarchiveCar(ctx, user.ID, scope.CarID)
	}()
	close(start)
	first, second := <-results, <-results
	if !((first == nil && errors.Is(second, ErrCarLimit)) || (second == nil && errors.Is(first, ErrCarLimit))) {
		t.Fatalf("competing quota writes = %v and %v", first, second)
	}
	if persisted, err := db.User(ctx, user.ID); err != nil || persisted.ActiveCarCount != 1 {
		t.Fatalf("user after competing writes = %+v, error = %v", persisted, err)
	}
}

func TestDeleteArchivedCarPreservesSharedUploads(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	first, err := db.EnsureUserWithDefaultCar(ctx, 101, "First")
	if err != nil {
		t.Fatal(err)
	}
	other, err := db.EnsureUserWithDefaultCar(ctx, 202, "Other")
	if err != nil {
		t.Fatal(err)
	}
	target := migrationActiveCar(t, db, first.ID)
	remaining := migrationActiveCar(t, db, other.ID)
	migrationExec(t, db, "UPDATE cars SET photo_path = 'legacy.jpg' WHERE id IN (?, ?)", target.CarID, remaining.CarID)
	migrationExec(t, db, `
		INSERT INTO expenses (id, car_id, entry_date, category, amount_kopecks, created_at, updated_at)
		VALUES (11, ?1, '2026-12-11', 'fuel', 320000, '2026-12-11', '2026-12-11'),
		       (12, ?2, '2026-12-11', 'fuel', 450000, '2026-12-11', '2026-12-11')`, target.CarID, remaining.CarID)
	migrationExec(t, db, `
		INSERT INTO attachments (id, car_id, expense_id, file_path, content_type, size_bytes, created_at)
		VALUES (15, ?1, 11, 'own.jpg', 'image/jpeg', 100, '2026-12-11'),
		       (16, ?2, 12, 'other.jpg', 'image/jpeg', 100, '2026-12-11')`, target.CarID, remaining.CarID)
	migrationExec(t, db, `
		INSERT INTO telegram_intake_batches (id, car_id, chat_id, attachment_id, created_at)
		VALUES (4, ?1, 101, 15, '2026-12-11'),
		       (5, ?2, 202, 16, '2026-12-11')`, target.CarID, remaining.CarID)
	migrationExec(t, db, `
		INSERT INTO telegram_chat_state (chat_id, user_id, active_car_id, mode, pending_file_path, last_expense_id, last_intake_batch_id, updated_at)
		VALUES (101, ?1, ?2, 'pending_photo', 'pending.jpg', 11, 4, '2026-12-11')`, first.ID, target.CarID)
	migrationExec(t, db, `
		INSERT INTO telegram_chat_state (chat_id, user_id, active_car_id, last_intake_batch_id, updated_at)
		VALUES (202, ?, ?, 5, '2026-12-11')`, other.ID, remaining.CarID)
	if _, err := db.DB.ExecContext(ctx, "UPDATE telegram_intake_batches SET expense_id = 12 WHERE id = 4"); err == nil {
		t.Fatal("linked a batch to another car's expense")
	}
	if _, err := db.DB.ExecContext(ctx, "UPDATE telegram_chat_state SET last_intake_batch_id = 4 WHERE chat_id = 202"); err == nil {
		t.Fatal("linked a chat to another car's intake batch")
	}
	if err = db.ArchiveCar(ctx, first.ID, target.CarID); err != nil {
		t.Fatal(err)
	}
	if pointer := migrationValue[sql.NullInt64](t, db, "SELECT last_intake_batch_id FROM telegram_chat_state WHERE chat_id = 101"); pointer.Valid {
		t.Fatalf("archived car kept intake batch %d", pointer.Int64)
	}
	if pointer := migrationValue[int](t, db, "SELECT last_intake_batch_id FROM telegram_chat_state WHERE chat_id = 202"); pointer != 5 {
		t.Fatalf("other car intake pointer = %d", pointer)
	}
	paths, err := db.DeleteCar(ctx, first.ID, target.CarID)
	if err != nil || !slices.Equal(paths, []string{"own.jpg", "pending.jpg"}) {
		t.Fatalf("upload paths to delete = %v, error = %v", paths, err)
	}
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM expenses WHERE id = 11"); count != 0 {
		t.Fatalf("deleted car retained %d expenses", count)
	}
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM telegram_intake_batches WHERE id = 4"); count != 0 {
		t.Fatalf("deleted car retained intake batch")
	}
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM telegram_intake_batches WHERE car_id = ? AND id = 5", remaining.CarID); count != 1 {
		t.Fatalf("remaining intake batches = %d", count)
	}
	if photo := migrationValue[string](t, db, "SELECT photo_path FROM cars WHERE id = ?", remaining.CarID); photo != "legacy.jpg" {
		t.Fatalf("remaining car's photo = %q", photo)
	}
	if file := migrationValue[string](t, db, "SELECT file_path FROM attachments WHERE car_id = ?", remaining.CarID); file != "other.jpg" {
		t.Fatalf("remaining car's attachment = %q", file)
	}
	st, err := db.TelegramState(ctx, 101)
	if err != nil || st.ActiveCarID != 0 || st.LastExpenseID != nil || st.PendingFilePath != nil || st.Mode != domain.ChatModeIdle {
		t.Fatalf("Telegram state for deleted car = %+v, error = %v", st, err)
	}
	assertMigrationForeignKeys(t, db)
}

func TestActiveRosterInvalidatesOnlyOwnersTelegramMenu(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	if err := db.GrantWhitelist(ctx, 101); err != nil {
		t.Fatal(err)
	}
	first, err := db.EnsureUserWithDefaultCar(ctx, 101, "First")
	if err != nil {
		t.Fatal(err)
	}
	other, err := db.EnsureUserWithDefaultCar(ctx, 202, "Other")
	if err != nil {
		t.Fatal(err)
	}
	migrationExec(t, db, `
		INSERT INTO telegram_chat_state (chat_id, user_id, menu_configured_at, updated_at)
		VALUES (101, ?, 'configured', '2026-12-11'), (202, ?, 'configured', '2026-12-11')`, first.ID, other.ID)
	car, err := db.CreateCar(ctx, first.ID, "Extra")
	if err != nil {
		t.Fatal(err)
	}
	for _, change := range []func() error{
		func() error { return nil },
		func() error { return db.ArchiveCar(ctx, first.ID, car.ID) },
		func() error { return db.UnarchiveCar(ctx, first.ID, car.ID) },
	} {
		if err := change(); err != nil {
			t.Fatal(err)
		}
		if menu := migrationValue[sql.NullString](t, db, "SELECT menu_configured_at FROM telegram_chat_state WHERE chat_id = 101"); menu.Valid {
			t.Fatalf("menu retained configuration %q after roster change", menu.String)
		}
		if menu := migrationValue[string](t, db, "SELECT menu_configured_at FROM telegram_chat_state WHERE chat_id = 202"); menu != "configured" {
			t.Fatalf("another account's menu = %q", menu)
		}
		migrationExec(t, db, "UPDATE telegram_chat_state SET menu_configured_at = 'configured' WHERE chat_id = 101")
	}
}
