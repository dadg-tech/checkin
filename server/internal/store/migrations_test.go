package store

import (
	"context"
	"database/sql"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"github.com/pressly/goose/v3"
)

var (
	migrationTemplatesMu sync.Mutex
	migrationTemplates   = map[int64][]byte{}
)

func migrationTemplate(version int64) ([]byte, error) {
	migrationTemplatesMu.Lock()
	defer migrationTemplatesMu.Unlock()
	if data, ok := migrationTemplates[version]; ok {
		return data, nil
	}
	dir, err := os.MkdirTemp("", "checkin-migration-template-*")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "template.sqlite")
	// Reuse only pristine, closed snapshots. Each test still receives a
	// separate copy and runs its own upgrade with the data it seeded.
	var base int64
	for v := range migrationTemplates {
		if v < version && v > base {
			base = v
		}
	}
	if base > 0 {
		if err := os.WriteFile(path, migrationTemplates[base], 0600); err != nil {
			return nil, err
		}
	}
	ctx := context.Background()
	db, err := Open(ctx, path)
	if err != nil {
		return nil, err
	}
	if _, err := db.DB.ExecContext(ctx, "PRAGMA synchronous = OFF; PRAGMA temp_store = MEMORY;"); err != nil {
		_ = db.DB.Close()
		return nil, err
	}
	files, err := fs.Sub(migrations, "migrations")
	if err != nil {
		_ = db.DB.Close()
		return nil, err
	}
	provider, err := goose.NewProvider(goose.DialectSQLite3, db.DB, files)
	if err != nil {
		_ = db.DB.Close()
		return nil, err
	}
	if _, err := provider.UpTo(ctx, version); err != nil {
		_ = db.DB.Close()
		return nil, err
	}
	if _, err := db.DB.ExecContext(ctx, "PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode = DELETE;"); err != nil {
		_ = db.DB.Close()
		return nil, err
	}
	if err := db.DB.Close(); err != nil {
		return nil, err
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	migrationTemplates[version] = data
	return data, nil
}

func migrationDB(t *testing.T, version int64) (*Store, *goose.Provider) {
	t.Helper()
	if os.Getenv("CHECKIN_SKIP_MIGRATION_TESTS_IN_RACE") == "1" {
		t.Skip("SQLite schema migration tests run in the non-race store pass")
	}
	data, err := migrationTemplate(version)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "checkin.sqlite")
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	db, err := Open(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.DB.Close() })
	if _, err := db.DB.ExecContext(t.Context(), "PRAGMA synchronous = OFF; PRAGMA temp_store = MEMORY;"); err != nil {
		t.Fatal(err)
	}
	files, err := fs.Sub(migrations, "migrations")
	if err != nil {
		t.Fatal(err)
	}
	provider, err := goose.NewProvider(goose.DialectSQLite3, db.DB, files)
	if err != nil {
		t.Fatal(err)
	}
	return db, provider
}

func migrationExec(t *testing.T, db *Store, query string, args ...any) {
	t.Helper()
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
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM pragma_foreign_key_check"); count != 0 {
		t.Fatalf("foreign key violations = %d", count)
	}
}

func TestWorkOrderMigrationPreservesPaymentsAndServiceHistory(t *testing.T) {
	t.Parallel()
	db, provider := migrationDB(t, 45)
	car := migrationCar(t, db, 101)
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
	if _, err := provider.UpTo(ctx, 47); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if migrationValue[bool](t, db, "SELECT confirmed_visit FROM telegram_intake_batches WHERE expense_id = 12") {
		t.Fatal("upgrade confirmed a pending payment")
	}
	estimateID := migrationValue[int64](t, db, `INSERT INTO agreed_estimates
		(car_id, text, created_at, request_key, request_hash) VALUES (?, 'ТО 3300', '', 'quote', zeroblob(32)) RETURNING id`, carID)
	migrationExec(t, db, `
		INSERT INTO service_logs(id, car_id, kind, title, done_date, created_at, updated_at)
		VALUES (2, ?1, 'service', 'Замена масла', '2026-03-01', '', ''),
		       (3, ?1, 'service', 'Замена фильтра', '2026-03-01', '', '');
		INSERT INTO service_log_payments(car_id, service_log_id, expense_id) VALUES (?1, 2, 12), (?1, 3, 12);
		UPDATE telegram_intake_batches SET confirmed_visit = 1 WHERE car_id = ?1 AND expense_id = 12;
		INSERT INTO work_orders(car_id, expense_id, estimate_id, text, created_at, request_key, request_hash, log_ids)
		VALUES (?1, 12, ?2, '', '', 'visit', zeroblob(32), '[2,3]')`, carID, estimateID)
	assertMigrationForeignKeys(t, db)
	if _, err := provider.DownTo(ctx, 46); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM service_logs WHERE car_id = ?", carID); count != 3 {
		t.Fatalf("logs after rollback = %d", count)
	}
	if amount := migrationValue[int64](t, db, "SELECT SUM(amount_kopecks) FROM expenses WHERE car_id = ?", carID); amount != 470000 {
		t.Fatalf("payment total after rollback = %d", amount)
	}
	if _, err := provider.UpTo(ctx, 47); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM service_logs WHERE car_id = ?", carID); count != 3 {
		t.Fatalf("logs after re-upgrade = %d", count)
	}
	if title := migrationValue[string](t, db, "SELECT title FROM service_logs WHERE car_id = ? AND expense_id = 11", carID); title != "Диагностика" {
		t.Fatalf("legacy paid service after re-upgrade = %q", title)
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

func TestStage3MigrationPreservesOdometerHistory(t *testing.T) {
	t.Parallel()
	db, provider := migrationDB(t, 1)
	migrationExec(t, db, `
		INSERT INTO cars (id, name, odometer_km, odometer_updated_at, updated_at)
		VALUES (1, 'Old car', 82000, '2026-12-01', '2026-12-01');
		INSERT INTO expenses (id, entry_date, category, amount_kopecks, odometer_km, created_at, updated_at)
		VALUES (11, '2026-12-01', 'fuel', 400001, 82000, '2026-12-01', '2026-12-01');
		INSERT INTO odometer_readings (id, odometer_km, recorded_date, source, expense_id, created_at) VALUES
		    (1, 81000, '2026-11-01', 'manual', NULL, '2026-11-01'),
		    (2, 82000, '2026-12-01', 'expense', 11, '2026-12-01'),
		    (3, 80000, '2026-10-01', 'manual', NULL, '2026-10-01');
		DELETE FROM odometer_readings WHERE id = 3;
	`)
	if _, err := provider.UpTo(t.Context(), 2); err != nil {
		t.Fatal(err)
	}
	if count := migrationValue[int](t, db, `
		SELECT COUNT(*) FROM odometer_readings WHERE service_log_id IS NULL AND
		((id = 1 AND odometer_km = 81000 AND expense_id IS NULL) OR
		 (id = 2 AND odometer_km = 82000 AND expense_id = 11))`); count != 2 {
		t.Fatalf("original readings after migration = %d", count)
	}
	migrationExec(t, db, `
		INSERT INTO service_logs (id, kind, title, done_date, created_at, updated_at)
		VALUES (10, 'repair', 'Подвеска', '2026-12-08', '2026-12-08', '2026-12-08');
	`)
	id := migrationValue[int](t, db, `
		INSERT INTO odometer_readings (odometer_km, recorded_date, source, service_log_id, created_at)
		VALUES (83000, '2026-12-08', 'service', 10, '2026-12-08') RETURNING id`)
	if id <= 3 {
		t.Fatalf("service reading reused pre-migration ID %d", id)
	}
	migrationExec(t, db, "UPDATE cars SET odometer_km = 83000, odometer_updated_at = '2026-12-08'")

	if _, err := provider.DownTo(t.Context(), 1); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM odometer_readings"); count != 2 {
		t.Fatalf("readings after rollback = %d", count)
	}
	if value := migrationValue[string](t, db, "SELECT odometer_km || ':' || odometer_updated_at FROM cars"); value != "82000:2026-12-01" {
		t.Fatalf("car odometer after rollback = %s", value)
	}
	// Migration 14 supplies car-scoped readings for the odometer reconciler.
	ctx := t.Context()
	if _, err := provider.UpTo(ctx, 14); err != nil {
		t.Fatal(err)
	}
	tx, err := db.DB.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, "DELETE FROM expenses WHERE id = 11"); err != nil {
		t.Fatal(err)
	}
	if err := reconcileOdometer(ctx, tx, 1); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	if value := migrationValue[string](t, db, "SELECT odometer_km || ':' || odometer_updated_at FROM cars WHERE id = 1"); value != "81000:2026-11-01" {
		t.Fatalf("car odometer after expense deletion = %s", value)
	}
}

func TestStage4MigrationAttachmentsAndBotState(t *testing.T) {
	t.Parallel()
	db, provider := migrationDB(t, 3)
	migrationExec(t, db, `
		INSERT INTO expenses (id, entry_date, category, amount_kopecks, created_at, updated_at)
		VALUES (11, '2026-12-11', 'fuel', 320000, '2026-12-11', '2026-12-11');
		INSERT INTO attachments (id, expense_id, file_path, original_name, content_type, size_bytes, created_at)
		VALUES (32, 11, 'attachments/att-1.jpg', 'a.jpg', 'image/jpeg', 123, '2026-12-11');
		INSERT INTO telegram_chat_state (chat_id, last_expense_id, last_attachment_id, updated_at)
		VALUES (12345, 11, 32, '2026-12-11');
	`)
	if _, err := provider.DownTo(t.Context(), 2); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if value := migrationValue[int](t, db, "SELECT amount_kopecks FROM expenses WHERE id = 11"); value != 320000 {
		t.Fatalf("expense after rollback = %d", value)
	}
}

func TestStage5MigrationTemplatesAndBotState(t *testing.T) {
	t.Parallel()
	db, provider := migrationDB(t, 3)
	migrationExec(t, db, `
		INSERT INTO expenses (id, entry_date, category, amount_kopecks, created_at, updated_at)
		VALUES (11, '2026-12-11', 'fuel', 320000, '2026-12-11', '2026-12-11');
		INSERT INTO telegram_chat_state (chat_id, mode, draft_json, last_expense_id, updated_at)
		VALUES (1001, 'clarify_expense', '{"category":"fuel"}', 11, '2026-12-11');
	`)
	if _, err := provider.UpTo(t.Context(), 4); err != nil {
		t.Fatal(err)
	}
	assertStage5Chat(t, db, 1001, "clarify_expense", `{"category":"fuel"}`)

	migrationExec(t, db, `
		INSERT INTO expense_templates (id, name, category, amount_kopecks, liters_ml, comment, created_at, updated_at)
		VALUES (10, 'Лукойл 95', 'fuel', 320000, 42000, 'АИ-95', '2026-12-11', '2026-12-11');
	`)
	if _, err := provider.UpTo(t.Context(), 5); err != nil {
		t.Fatal(err)
	}
	if value := migrationValue[string](t, db, "SELECT name || ':' || amount_kopecks FROM expense_templates WHERE id = 10"); value != "Лукойл 95:320000" {
		t.Fatalf("template after UpTo(5) = %s", value)
	}
	migrationExec(t, db, `
		INSERT INTO telegram_chat_state (chat_id, mode, draft_json, last_expense_id, updated_at)
		VALUES (2002, 'confirm_template', '{"templateId":10,"category":"fuel"}', 11, '2026-12-11');
	`)
	if _, err := provider.DownTo(t.Context(), 3); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	assertStage5Chat(t, db, 2002, "idle", "{}")
	assertStage5Chat(t, db, 1001, "clarify_expense", `{"category":"fuel"}`)
}

func assertStage5Chat(t *testing.T, db *Store, chatID int64, mode, draft string) {
	t.Helper()
	var storedMode, storedDraft string
	var lastExpenseID int
	if err := db.DB.QueryRowContext(t.Context(), `
		SELECT mode, draft_json, last_expense_id FROM telegram_chat_state WHERE chat_id = ?`, chatID).
		Scan(&storedMode, &storedDraft, &lastExpenseID); err != nil {
		t.Fatal(err)
	}
	if storedMode != mode || storedDraft != draft || lastExpenseID != 11 {
		t.Fatalf("chat %d = (%q, %q, %d)", chatID, storedMode, storedDraft, lastExpenseID)
	}
}

func TestSaaSMigrationFreshRoundTrip(t *testing.T) {
	t.Parallel()
	db, provider := migrationDB(t, 14)
	if err := db.ClaimBootstrapOwner(t.Context(), 0); err != nil {
		t.Fatal(err)
	}
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM users"); count != 0 {
		t.Fatalf("users on fresh database = %d", count)
	}
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM tire_sets"); count != 0 {
		t.Fatalf("default tire sets counted as a garage: %d", count)
	}
	if _, err := provider.DownTo(t.Context(), 13); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM cars"); count != 0 {
		t.Fatalf("cars on rolled back database = %d", count)
	}
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM tire_sets WHERE season IN ('summer', 'winter') AND model = ''"); count != 2 {
		t.Fatalf("rolled back default tire sets = %d", count)
	}
}

func TestSaaSMigrationClaimsLegacyGarage(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 13)
	migrationExec(t, db, `
		INSERT INTO cars (id, name, photo_path, updated_at) VALUES (1, 'Legacy', 'car.jpg', '2026-12-11');
		INSERT INTO expenses (id, entry_date, category, amount_kopecks, idempotency_key, created_at, updated_at)
		VALUES (11, '2026-12-11', 'fuel', 320001, 'legacy-key', '2026-12-11', '2026-12-11');
		INSERT INTO maintenance_items (id, kind, title, remind_days_before, remind_km_before, created_at, updated_at, expected_amount_kopecks)
		VALUES (21, 'service', 'Oil', 3, 100, '2026-12-11', '2026-12-11', 750000);
		INSERT INTO car_issues (id, title, severity, status, reported_date, maintenance_item_id, mcp_request_key, created_at, updated_at)
		VALUES (31, 'Leak', 'medium', 'resolved', '2026-12-11', 21, 'issue-key', '2026-12-11', '2026-12-11');
		INSERT INTO service_logs (id, kind, title, done_date, issue_id, expense_id, maintenance_item_id, created_at, updated_at)
		VALUES (41, 'repair', 'Fix leak', '2026-12-11', 31, 11, 21, '2026-12-11', '2026-12-11');
		UPDATE car_issues SET resolved_log_id = 41 WHERE id = 31;
		INSERT INTO odometer_readings (id, odometer_km, recorded_date, source, service_log_id, mcp_request_key, created_at)
		VALUES (51, 82000, '2026-12-11', 'service', 41, 'reading-key', '2026-12-11');
		UPDATE sqlite_sequence SET seq = 77 WHERE name = 'odometer_readings';
		INSERT INTO reminder_deliveries (id, maintenance_item_id, stage, dedup_key, sent_at)
		VALUES (61, 21, 'due_soon', 'due-key', '2026-12-11');
		INSERT INTO expense_templates (id, name, category, idempotency_key, created_at, updated_at)
		VALUES (71, 'Fuel', 'fuel', 'template-key', '2026-12-11', '2026-12-11');
		INSERT INTO attachments (id, expense_id, file_path, content_type, size_bytes, created_at)
		VALUES (81, 11, 'attachments/legacy.jpg', 'image/jpeg', 100, '2026-12-11');
		INSERT INTO telegram_chat_state (chat_id, mode, draft_json, last_expense_id, last_attachment_id, updated_at) VALUES
		    (101, 'clarify_expense', '{"category":"fuel"}', 11, 81, '2026-12-11'),
		    (202, 'clarify_expense', '{"category":"fuel"}', 11, 81, '2026-12-11');
		INSERT INTO telegram_processed_messages (chat_id, message_id) VALUES (101, 1001), (202, 1001);
		INSERT INTO mcp_tokens (id, owner_id, name, digest, created_at, expires_at) VALUES
		    (91, 101, 'Owner', X'A1', 0, 100),
		    (92, 202, 'Other Telegram ID', X'B2', 0, 100);
		UPDATE cars SET vin = '1HGCM82650A000000' WHERE id = 1;
		INSERT INTO car_passport_items (car_id, position, key, value) VALUES (1, 0, 'Масло', '5W-30');
		UPDATE tire_sets SET model = 'Hakkapeliitta', size = '235/55 R18', storage_location = 'Балкон' WHERE season = 'winter';
		INSERT INTO tire_changeovers (id, season, date, odometer_km) VALUES (3, 'winter', '2026-11-01', 80000);
		UPDATE expenses SET is_full_tank = 0, missed_previous = 1 WHERE id = 11;
		INSERT INTO telegram_intake_batches (id, chat_id, expense_id, attachment_id, created_at)
		VALUES (7, 101, 11, 81, '2026-12-11'), (8, 202, 11, 81, '2026-12-11');
		UPDATE telegram_chat_state SET last_intake_batch_id = 7 WHERE chat_id = 101;
		UPDATE telegram_chat_state SET last_intake_batch_id = 8 WHERE chat_id = 202;
		UPDATE sqlite_sequence SET seq = 90 WHERE name = 'telegram_intake_batches';
	`)
	if _, err := provider.Up(ctx); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	now := time.Unix(5, 0)
	if err := db.ClaimBootstrapOwner(ctx, 0); err == nil {
		t.Fatal("claim without configured Telegram ID succeeded")
	}
	if _, err := db.CarScope(ctx, 1, 1); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unclaimed car access = %v", err)
	}
	if _, _, err := db.MCPTokenAccess(ctx, []byte{0xA1}, now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unclaimed MCP token access = %v", err)
	}
	if err := db.ClaimBootstrapOwner(ctx, 101); err != nil {
		t.Fatal(err)
	}
	if err := db.ClaimBootstrapOwner(ctx, 202); err != nil {
		t.Fatal(err)
	}
	user, err := db.EnsureUserWithDefaultCar(ctx, 101, "Legacy owner")
	if err != nil || user.ID != 1 || user.TelegramID != 101 || user.ActiveCarCount != 1 {
		t.Fatalf("claimed user = %+v, error = %v", user, err)
	}
	if id, scopes, err := db.MCPTokenAccess(ctx, []byte{0xA1}, now); id != user.ID || scopes != MCPWrite || err != nil {
		t.Fatalf("claimed MCP token user = %d, scopes = %d, error = %v", id, scopes, err)
	}
	if _, _, err := db.MCPTokenAccess(ctx, []byte{0xB2}, now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("mismatched legacy MCP token access = %v", err)
	}
	st, err := db.TelegramState(ctx, 101)
	if err != nil || st.UserID != user.ID || st.ActiveCarID != 1 || st.LastExpenseID == nil || *st.LastExpenseID != 11 ||
		st.LastAttachmentID == nil || *st.LastAttachmentID != 81 || st.Mode != domain.ChatModeClarifyExpense {
		t.Fatalf("claimed Telegram state = %+v, error = %v", st, err)
	}
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM telegram_chat_state WHERE chat_id = 202"); count != 0 {
		t.Fatalf("non-owner legacy chat state count = %d", count)
	}
	for _, chatID := range []int64{101, 202} {
		if processed, err := db.TelegramMessageProcessed(ctx, chatID, 1001); !processed || err != nil {
			t.Fatalf("processed message in chat %d = %t, error = %v", chatID, processed, err)
		}
	}
	assertLegacyGarage(t, db, true)
	assertPreservedUpstream(t, db, true)

	if _, err := provider.DownTo(ctx, 13); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	assertLegacyGarage(t, db, false)
	assertPreservedUpstream(t, db, false)
	if owners := migrationValue[string](t, db, "SELECT group_concat(owner_id, ',') FROM (SELECT owner_id FROM mcp_tokens ORDER BY id)"); owners != "101,202" {
		t.Fatalf("rolled back MCP owners = %q", owners)
	}
}

func assertLegacyGarage(t *testing.T, db *Store, scoped bool) {
	t.Helper()
	query := `
		SELECT c.name || ':' || c.photo_path || ':' || e.amount_kopecks || ':' || e.idempotency_key ||
		       ':' || m.expected_amount_kopecks || ':' || i.mcp_request_key || ':' || o.odometer_km ||
		       ':' || o.mcp_request_key || ':' || a.file_path || ':' || r.dedup_key || ':' || x.idempotency_key
		FROM cars c
		JOIN expenses e ON e.id = 11
		JOIN service_logs l ON l.expense_id = e.id
		JOIN maintenance_items m ON m.id = l.maintenance_item_id
		JOIN car_issues i ON i.id = l.issue_id AND i.resolved_log_id = l.id AND i.maintenance_item_id = m.id
		JOIN odometer_readings o ON o.service_log_id = l.id
		JOIN reminder_deliveries r ON r.maintenance_item_id = m.id
		JOIN attachments a ON a.expense_id = e.id
		JOIN expense_templates x ON x.id = 71
		WHERE c.id = 1`
	if scoped {
		query += ` AND c.user_id = 1 AND e.car_id = 1 AND l.car_id = 1 AND m.car_id = 1
		            AND i.car_id = 1 AND o.car_id = 1 AND r.car_id = 1 AND a.car_id = 1 AND x.car_id = 1`
	}
	if value := migrationValue[string](t, db, query); value != "Legacy:car.jpg:320001:legacy-key:750000:issue-key:82000:reading-key:attachments/legacy.jpg:due-key:template-key" {
		t.Fatalf("legacy garage values = %q", value)
	}
	if seq := migrationValue[int](t, db, "SELECT seq FROM sqlite_sequence WHERE name = 'odometer_readings'"); seq != 77 {
		t.Fatalf("odometer sequence = %d", seq)
	}
}

func assertPreservedUpstream(t *testing.T, db *Store, scoped bool) {
	t.Helper()
	if vin := migrationValue[string](t, db, "SELECT vin FROM cars WHERE id = 1"); vin != "1HGCM82650A000000" {
		t.Fatalf("vin = %q", vin)
	}
	if item := migrationValue[string](t, db, "SELECT key || ':' || value FROM car_passport_items WHERE car_id = 1 AND position = 0"); item != "Масло:5W-30" {
		t.Fatalf("passport item = %q", item)
	}
	tireWhere := "season = 'winter'"
	if scoped {
		tireWhere = "car_id = 1 AND season = 'winter'"
	}
	if winter := migrationValue[string](t, db, "SELECT model || ':' || size || ':' || storage_location FROM tire_sets WHERE "+tireWhere); winter != "Hakkapeliitta:235/55 R18:Балкон" {
		t.Fatalf("winter tires = %q", winter)
	}
	setQuery := "SELECT COUNT(*) FROM tire_sets"
	if scoped {
		setQuery = "SELECT COUNT(*) FROM tire_sets WHERE car_id = 1"
	}
	if sets := migrationValue[int](t, db, setQuery); sets != 2 {
		t.Fatalf("tire sets = %d", sets)
	}
	changeQuery := "SELECT season || ':' || odometer_km FROM tire_changeovers WHERE id = 3"
	wantChange := "winter:80000"
	if scoped {
		changeQuery = "SELECT car_id || ':' || season || ':' || odometer_km FROM tire_changeovers WHERE id = 3"
		wantChange = "1:winter:80000"
	}
	if change := migrationValue[string](t, db, changeQuery); change != wantChange {
		t.Fatalf("tire changeover = %q", change)
	}
	if flags := migrationValue[string](t, db, "SELECT is_full_tank || ':' || missed_previous FROM expenses WHERE id = 11"); flags != "0:1" {
		t.Fatalf("fuel flags = %q", flags)
	}
	if scoped {
		if carID := migrationValue[int](t, db, "SELECT car_id FROM telegram_intake_batches WHERE id = 7"); carID != 1 {
			t.Fatalf("intake batch car = %d", carID)
		}
	}
	if batches := migrationValue[int](t, db, "SELECT COUNT(*) FROM telegram_intake_batches WHERE id IN (7, 8)"); batches != 2 {
		t.Fatalf("intake batches = %d", batches)
	}
	if pointer := migrationValue[int](t, db, "SELECT last_intake_batch_id FROM telegram_chat_state WHERE chat_id = 101"); pointer != 7 {
		t.Fatalf("intake pointer = %d", pointer)
	}
	if path := migrationValue[string](t, db, `
		SELECT attachments.file_path FROM telegram_intake_batches AS batches
		JOIN attachments ON attachments.id = batches.attachment_id WHERE batches.id = 7`); path != "attachments/legacy.jpg" {
		t.Fatalf("intake attachment = %q", path)
	}
	if seq := migrationValue[int](t, db, "SELECT seq FROM sqlite_sequence WHERE name = 'telegram_intake_batches'"); seq != 90 {
		t.Fatalf("intake sequence = %d", seq)
	}
	fuelIndex := "expenses(entry_date, id) WHERE category = 'fuel'"
	if scoped {
		fuelIndex = "expenses(car_id, entry_date, id) WHERE category = 'fuel'"
	}
	if sqlText := migrationValue[string](t, db, "SELECT sql FROM sqlite_master WHERE name = 'expenses_fuel_date_idx'"); sqlText != "CREATE INDEX expenses_fuel_date_idx ON "+fuelIndex {
		t.Fatalf("fuel index = %s", sqlText)
	}
	intakeIndex := "telegram_intake_batches_chat_idx"
	if scoped {
		intakeIndex = "telegram_intake_batches_car_chat_idx"
	}
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = ?", intakeIndex); count != 1 {
		t.Fatalf("intake index %s count = %d", intakeIndex, count)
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

func TestNotificationSettingsMigration(t *testing.T) {
	t.Parallel()
	db, provider := migrationDB(t, 16)
	migrationExec(t, db, `
		INSERT INTO users (id, telegram_id, display_name, created_at, updated_at)
		VALUES (1, 101, 'Owner', '2026-12-11', '2026-12-11')`)
	if _, err := provider.UpTo(t.Context(), 40); err != nil {
		t.Fatal(err)
	}
	migrationExec(t, db, `
		INSERT INTO users (id, telegram_id, created_at, updated_at, notify_due_soon, notify_overdue, notify_monthly_report)
		VALUES (2, 102, '2026-12-11', '2026-12-11', 0, 0, 0)`)
	if _, err := provider.UpTo(t.Context(), 41); err != nil {
		t.Fatal(err)
	}
	checkSettings := func() {
		t.Helper()
		if settings := migrationValue[string](t, db, `SELECT notify_due_soon || notify_overdue ||
			notify_monthly_report || notify_missed_fuel FROM users WHERE id = 1 AND telegram_id = 101`); settings != "1111" {
			t.Fatalf("migrated owner settings = %q", settings)
		}
		if enabled := migrationValue[bool](t, db, "SELECT notify_missed_fuel FROM users WHERE id = 2"); enabled {
			t.Fatal("migration enabled missed fuel reminders for a muted account")
		}
	}
	checkSettings()
	if _, err := provider.DownTo(t.Context(), 40); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(t.Context(), 41); err != nil {
		t.Fatal(err)
	}
	checkSettings()
	if _, err := provider.DownTo(t.Context(), 16); err != nil {
		t.Fatal(err)
	}
	if name := migrationValue[string](t, db, "SELECT display_name FROM users WHERE telegram_id = 101"); name != "Owner" {
		t.Fatalf("owner after downgrade = %q", name)
	}
}

// Seed old schemas directly. The application only opens migrated garages.
func migrationCar(t *testing.T, db *Store, telegramID int64) *CarStore {
	t.Helper()
	user := migrationValue[domain.UserID](t, db, `INSERT INTO users (telegram_id, created_at, updated_at)
		VALUES (?, '2026-01-01', '2026-01-01') RETURNING id`, telegramID)
	car := migrationValue[domain.CarID](t, db, `INSERT INTO cars (user_id, name, created_at, updated_at)
		VALUES (?, 'Авто', '2026-01-01', '2026-01-01') RETURNING id`, user)
	return db.ForCar(domain.CarScope{UserID: user, CarID: car})
}

func TestSaaSMigrationRejectsLossyDowngrade(t *testing.T) {
	t.Parallel()
	for _, testCase := range []string{"second account", "archived extra car", "archived only car", "pro entitlement"} {
		t.Run(testCase, func(t *testing.T) {
			t.Parallel()
			ctx := t.Context()
			db, provider := migrationDB(t, 18)
			scope := migrationCar(t, db, 101).scope
			switch testCase {
			case "second account":
				migrationCar(t, db, 202)
			case "archived extra car", "archived only car":
				if err := db.ArchiveCar(ctx, scope.UserID, scope.CarID); err != nil {
					t.Fatal(err)
				}
				if testCase == "archived extra car" {
					migrationExec(t, db, `INSERT INTO cars (user_id, name, created_at, updated_at)
						VALUES (?, 'New', '2026-02-01', '2026-02-01')`, scope.UserID)
				}
			case "pro entitlement":
				migrationExec(t, db, `UPDATE users SET plan = 'pro', car_limit = 5 WHERE id = ?`, scope.UserID)
			}

			if _, err := provider.DownTo(ctx, 13); err == nil {
				t.Fatal("lossy downgrade succeeded")
			}
			if _, err := db.CarScope(ctx, scope.UserID, scope.CarID); err != nil {
				t.Fatalf("owner's car inaccessible after refused downgrade: %v", err)
			}
			assertMigrationForeignKeys(t, db)
		})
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

func TestAccessMigrationWhitelistsExistingUsers(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 34)
	if _, err := db.DB.ExecContext(ctx, `
		INSERT INTO users (telegram_id, display_name, plan, created_at, updated_at)
		VALUES (42, 'Бета', 'free', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, 35); err != nil {
		t.Fatal(err)
	}
	var whitelisted int
	if err := db.DB.QueryRowContext(ctx, `SELECT whitelisted FROM users WHERE telegram_id = 42`).Scan(&whitelisted); err != nil || whitelisted != 1 {
		t.Fatalf("whitelisted = %d, %v", whitelisted, err)
	}
	if _, err := db.DB.ExecContext(ctx, `SELECT plan FROM users`); err == nil {
		t.Fatal("plan column still exists")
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
	path := migrationValue[string](t, db, "SELECT file FROM pragma_database_list WHERE name = 'main'")
	other, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { other.DB.Close() })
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

func TestCarPassportMigrationPreservesProfile(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 10)
	migrationExec(t, db, `INSERT INTO cars (id, name, spec, plate, photo_focal_y, photo_style, updated_at)
		VALUES (1, 'VW Tiguan', '2.0 TSI', 'А 418 МР 777', 65, 'studio', ?)`, domain.Timestamp())

	requireProfile := func() {
		t.Helper()
		var name, spec, plate, style string
		var focal int64
		err := db.DB.QueryRowContext(ctx, `
			SELECT name, spec, plate, photo_focal_y, photo_style FROM cars WHERE id = 1`).
			Scan(&name, &spec, &plate, &focal, &style)
		if err != nil {
			t.Fatal(err)
		}
		if name != "VW Tiguan" || spec != "2.0 TSI" || plate != "А 418 МР 777" || focal != 65 || style != "studio" {
			t.Fatalf("profile was not preserved: %s %s %s %d %s", name, spec, plate, focal, style)
		}
	}

	if _, err := provider.UpTo(ctx, 13); err != nil {
		t.Fatal(err)
	}
	requireProfile()
	if vin := migrationValue[string](t, db, "SELECT vin FROM cars WHERE id=1"); vin != "" {
		t.Fatalf("unexpected VIN %q", vin)
	}
	if count := migrationValue[int](t, db, "SELECT count(*) FROM car_passport_items WHERE car_id=1"); count != 0 {
		t.Fatalf("unexpected passport items: %d", count)
	}
	migrationExec(t, db, `UPDATE cars SET vin = '1HGCM82650A000000' WHERE id = 1;
		INSERT INTO car_passport_items (car_id, position, key, value) VALUES (1, 0, 'Масло', '5W-30')`)
	if _, err := provider.DownTo(ctx, 10); err != nil {
		t.Fatal(err)
	}
	requireProfile()
}

func TestSaaSMigrationSeedsBothTireSetsForExistingAndNewCars(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 13)
	migrationExec(t, db, `
		DELETE FROM tire_sets;
		INSERT INTO cars (id, name, updated_at) VALUES (1, 'Legacy', '2026-12-11');
	`)
	if _, err := provider.UpTo(ctx, 14); err != nil {
		t.Fatal(err)
	}
	assertBothTireSets(t, db, 1)
	created := migrationValue[domain.CarID](t, db, `INSERT INTO cars (user_id, name, created_at, updated_at)
		SELECT user_id, 'Second', '', '' FROM cars WHERE id = 1 RETURNING id`)
	assertBothTireSets(t, db, created)
	assertBothTireSets(t, db, 1)
}

func TestSaaSMigrationKeepsCustomTiresWithoutCar(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 13)
	migrationExec(t, db, `
		UPDATE tire_sets SET model = 'Pilot', size = '225/45 R17', purchase_date = '2026-05-01', storage_location = 'Гараж'
		WHERE season = 'summer';
		INSERT INTO tire_changeovers (id, season, date, odometer_km) VALUES (4, 'summer', '2026-05-02', 15000);
	`)
	if _, err := provider.UpTo(ctx, 14); err != nil {
		t.Fatal(err)
	}
	assertBothTireSets(t, db, 1)
	if model := migrationValue[string](t, db, "SELECT model || ':' || size FROM tire_sets WHERE car_id = 1 AND season = 'summer'"); model != "Pilot:225/45 R17" {
		t.Fatalf("custom tires = %s", model)
	}
	if winter := migrationValue[string](t, db, "SELECT model || size || COALESCE(purchase_date, '') || storage_location FROM tire_sets WHERE car_id = 1 AND season = 'winter'"); winter != "" {
		t.Fatalf("seeded winter tires = %q", winter)
	}
	if change := migrationValue[string](t, db, "SELECT season || ':' || odometer_km FROM tire_changeovers WHERE id = 4 AND car_id = 1"); change != "summer:15000" {
		t.Fatalf("changeover = %s", change)
	}
	if _, err := provider.DownTo(ctx, 13); err != nil {
		t.Fatal(err)
	}
	if model := migrationValue[string](t, db, "SELECT model FROM tire_sets WHERE season = 'summer'"); model != "Pilot" {
		t.Fatalf("downgraded summer model = %s", model)
	}
	if winters := migrationValue[int](t, db, "SELECT COUNT(*) FROM tire_sets WHERE season = 'winter'"); winters != 1 {
		t.Fatalf("winter sets = %d", winters)
	}
}

func TestOnboardingExcludesExistingAndAdditionalCars(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 15)
	migrationExec(t, db, `
		INSERT INTO users (id, telegram_id, display_name, created_at, updated_at)
		VALUES (1, 101, 'First', '2026-01-01', '2026-01-01');
		INSERT INTO cars (user_id, name, created_at, updated_at)
		VALUES (1, 'Мой автомобиль', '2026-01-01', '2026-01-01')`)
	if _, err := provider.UpTo(ctx, 16); err != nil {
		t.Fatal(err)
	}
	migrationExec(t, db, `INSERT INTO cars (user_id, name, created_at, updated_at) VALUES (1, 'Extra', '', '')`)
	if total := migrationValue[int](t, db, `SELECT count(*) FROM cars WHERE user_id = 1`); total != 2 {
		t.Fatalf("total cars = %d, want 2", total)
	}
	if count := migrationValue[int](t, db, `SELECT count(*) FROM cars WHERE user_id = 1 AND onboarding_state IS NOT 'pending'`); count != 2 {
		t.Fatalf("existing and additional cars exempt from onboarding = %d", count)
	}
}

func TestSubscriptionMigrationKeepsExistingRoles(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 60)
	migrationExec(t, db, `
		INSERT INTO users (id, telegram_id, display_name, created_at, updated_at, whitelisted, channel_member) VALUES
			(1, 101, 'Бета', 'x', 'x', 1, 0),
			(2, 102, 'Подписчик', 'x', 'x', 0, 1),
			(3, 103, 'Гость', 'x', 'x', 0, 0),
			(4, 104, 'Бывший участник', 'x', 'x', 0, 0);
		INSERT INTO beta_invites (code, creator_id, request_key, created_at, redeemed_by, redeemed_at) VALUES
			('a', 1, 'first', 'x', 2, 'y'), ('b', 1, 'second', 'x', 3, 'y');
		INSERT INTO telegram_chat_state (chat_id, user_id, menu_configured_at, updated_at)
		VALUES (102, 2, 'configured', 'x')`)
	// User access checks use the invite state from migration 71.
	if _, err := provider.UpTo(ctx, 71); err != nil {
		t.Fatal(err)
	}
	for id, role := range map[domain.UserID]string{1: "whitelist", 2: "club_member", 3: "invited_guest", 4: "read_only"} {
		user, err := db.User(ctx, id)
		if err != nil || user.Access.Role() != role {
			t.Fatalf("user %d after migration = %+v, %v", id, user, err)
		}
	}
	menu := func() bool {
		return migrationValue[bool](t, db, "SELECT menu_configured_at IS NOT NULL FROM telegram_chat_state WHERE chat_id = 102")
	}
	if menu() {
		t.Fatal("menu was not refreshed on upgrade")
	}
	migrationExec(t, db, "UPDATE telegram_chat_state SET menu_configured_at = 'ready'")
	stale, err := db.ChannelCache(ctx, 102)
	if err != nil {
		t.Fatal(err)
	}
	if ok, err := db.SaveChannelMemberIfUnchanged(ctx, 102, true, "a", stale); err != nil || !ok || !menu() {
		t.Fatalf("refresh without role change = %t, %v", ok, err)
	}
	if err := db.SaveChannelMember(ctx, 102, false, "b"); err != nil || menu() {
		t.Fatalf("menu after leaving the channel = %v", err)
	}
	if ok, err := db.SaveChannelMemberIfUnchanged(ctx, 102, true, "c", stale); err != nil || ok {
		t.Fatalf("stale lookup changed membership = %t, %v", ok, err)
	}
	if user, err := db.User(ctx, 2); err != nil || user.Access.Role() != "read_only" {
		t.Fatalf("former subscriber inherited guest writes = %+v, %v", user, err)
	}
	assertMigrationForeignKeys(t, db)
}

func TestWatchHookMigrationRoundTrip(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 66)
	car := migrationCar(t, db, 101)
	now := time.Unix(1_700_000_000, 0).UTC()
	if _, err := db.IssueAutomationToken(ctx, car.scope, "Fuel", domain.AutomationFuel, []byte{1, 2, 3}, now); err != nil {
		t.Fatal(err)
	}
	if _, err := db.IssueAutomationToken(ctx, car.scope, "Odo", domain.AutomationOdometer, []byte{4, 5, 6}, now); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, 67); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)

	watchTok, err := db.IssueAutomationToken(ctx, car.scope, "Watch", domain.AutomationWatch, []byte{7, 8, 9}, now)
	if err != nil || watchTok.Scope != domain.AutomationWatch {
		t.Fatalf("issue watch token after upgrade: %+v, err=%v", watchTok, err)
	}
	payload, err := domain.ValidateWatchPrepare(domain.WatchExpense, "2026-12-14", "2026-12-14", map[string]string{
		"category":  "Мойка",
		"amountRub": "600",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := car.PrepareWatchEntry(ctx, watchTok.ID, "k1", payload, now); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)

	if _, err := provider.DownTo(ctx, 66); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	tokens, err := db.AutomationTokens(ctx, car.scope, now)
	if err != nil || len(tokens) != 2 {
		t.Fatalf("existing fuel/odometer tokens after downgrade: %+v, err=%v", tokens, err)
	}

	if _, err := provider.UpTo(ctx, 67); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if _, err := db.IssueAutomationToken(ctx, car.scope, "Watch again", domain.AutomationWatch, []byte{10, 11, 12}, now); err != nil {
		t.Fatalf("issue watch token after re-upgrade: %v", err)
	}
}

func TestRetentionMigrationPreservesProductAnalyticsOnUpgradeAndRollback(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 67)
	car := migrationCar(t, db, 101)
	when := time.Date(2026, 12, 11, 15, 0, 0, 0, time.UTC)
	if err := db.RecordAnalyticsActivity(WithAnalyticsSource(ctx, "telegram"), car.scope.UserID, when); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, 68); err != nil {
		t.Fatal(err)
	}
	var started string
	if err := db.DB.QueryRowContext(ctx, "SELECT retention_started_at FROM product_analytics_meta").Scan(&started); err != nil {
		t.Fatal(err)
	}
	if _, err := time.Parse(time.RFC3339, started); err != nil {
		t.Fatalf("invalid retention coverage start %q: %v", started, err)
	}
	assertMigrationForeignKeys(t, db)
	if _, err := provider.DownTo(ctx, 67); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := db.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM product_analytics_events
		WHERE user_id = ? AND source = 'telegram' AND occurred_at = ?`, car.scope.UserID, when.Format(time.RFC3339)).Scan(&count); err != nil || count != 1 {
		t.Fatalf("legacy activity after rollback: count %d, err %v", count, err)
	}
	assertMigrationForeignKeys(t, db)
}

func TestOnboardingFunnelMigrationRoundTrip(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 68)
	car := migrationCar(t, db, 101)
	if _, err := provider.UpTo(ctx, 69); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if err := db.SetInterfaceTourVersion(ctx, car.scope.UserID, "tour_v1"); err != nil {
		t.Fatal(err)
	}
	if err := db.RecordOnboardingEvent(WithAnalyticsSource(ctx, "web"), car.scope.UserID, domain.OnboardingEventInput{
		Step: domain.OnboardingStepWelcome, Outcome: domain.OnboardingOutcomeViewed, Detail: domain.OnboardingDetailOwner,
	}, time.Unix(1_700_000_000, 0).UTC()); err != nil {
		t.Fatal(err)
	}
	if version := migrationValue[string](t, db, "SELECT interface_tour_version FROM users WHERE id = ?", car.scope.UserID); version != "tour_v1" {
		t.Fatalf("tour version after upgrade = %q", version)
	}
	if _, err := provider.DownTo(ctx, 68); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if _, err := provider.UpTo(ctx, 69); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if version := migrationValue[string](t, db, "SELECT interface_tour_version FROM users WHERE id = ?", car.scope.UserID); version != "" {
		t.Fatalf("tour version after re-upgrade = %q", version)
	}
}

func TestMiniAppAnalyticsSourceMigrationRoundTrip(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 89)
	car := migrationCar(t, db, 101)
	when := time.Date(2026, 12, 11, 15, 0, 0, 0, time.UTC)
	if err := db.RecordAnalyticsActivity(WithAnalyticsSource(ctx, "web"), car.scope.UserID, when); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, 90); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if err := db.RecordAnalyticsActivity(WithAnalyticsSource(ctx, "miniapp"), car.scope.UserID, when); err != nil {
		t.Fatal(err)
	}
	if err := db.RecordOnboardingEvent(WithAnalyticsSource(ctx, "miniapp"), car.scope.UserID, domain.OnboardingEventInput{
		Step: domain.OnboardingStepWelcome, Outcome: domain.OnboardingOutcomeViewed, Detail: domain.OnboardingDetailOwner,
	}, when); err != nil {
		t.Fatal(err)
	}
	if got := migrationValue[int](t, db, `SELECT COUNT(*) FROM product_analytics_events WHERE user_id = ? AND source = 'miniapp'`, car.scope.UserID); got != 1 {
		t.Fatalf("miniapp activity = %d", got)
	}
	if _, err := provider.DownTo(ctx, 89); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if got := migrationValue[int](t, db, `SELECT COUNT(*) FROM product_analytics_events WHERE user_id = ? AND source = 'miniapp'`, car.scope.UserID); got != 0 {
		t.Fatalf("downgrade left miniapp source: %d", got)
	}
	if got := migrationValue[int](t, db, `SELECT COUNT(*) FROM product_analytics_events WHERE user_id = ? AND source = 'web'`, car.scope.UserID); got != 2 {
		t.Fatalf("downgrade web rows = %d, want browser plus folded miniapp", got)
	}
	if _, err := db.DB.ExecContext(ctx, `INSERT INTO product_analytics_events (event_key, user_id, kind, source, occurred_at) VALUES ('bad', ?, 'activity', 'miniapp', ?)`, car.scope.UserID, when.Format(time.RFC3339)); err == nil {
		t.Fatal("pre-split schema accepted miniapp")
	}
	if _, err := provider.UpTo(ctx, 90); err != nil {
		t.Fatal(err)
	}
	if err := db.RecordAnalyticsActivity(WithAnalyticsSource(ctx, "miniapp"), car.scope.UserID, when.Add(24*time.Hour)); err != nil {
		t.Fatal(err)
	}
}

func TestSymptomPhotoMigrationRoundTrip(t *testing.T) {
	t.Parallel()
	db, provider := migrationDB(t, 74)
	car := migrationCar(t, db, 101)
	migrationExec(t, db, `
		INSERT INTO symptoms (id, car_id, recorded_date, odometer_km, note, file_path, content_type, service_zones)
		VALUES (31, ?, '2026-12-01', 81000, 'Стук', 'users/1/cars/1/symptoms/a.ogg', 'audio/ogg', '["engine"]'),
		       (32, ?, '2026-12-02', 82000, 'Тишина', NULL, NULL, '[]')`, car.scope.CarID, car.scope.CarID)
	if _, err := provider.UpTo(t.Context(), 75); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if got := migrationValue[int](t, db, `
		SELECT COUNT(*) FROM symptoms WHERE car_id = ? AND id IN (31, 32)
		AND (id = 32 OR (file_path = 'users/1/cars/1/symptoms/a.ogg' AND content_type = 'audio/ogg' AND service_zones = '["engine"]'))`, car.scope.CarID); got != 2 {
		t.Fatalf("symptoms after photo migration = %d", got)
	}
	migrationExec(t, db, `
		INSERT INTO symptoms (car_id, recorded_date, note, file_path, content_type)
		VALUES (?, '2026-12-03', 'Фото', 'users/1/cars/1/symptoms/a.jpg', 'image/jpeg')`, car.scope.CarID)
	if _, err := provider.DownTo(t.Context(), 74); err == nil {
		t.Fatal("lossy photo downgrade accepted")
	}
	if _, err := provider.UpTo(t.Context(), 74); err != nil {
		t.Fatal(err)
	}
}

func TestBankSourcesMigrationPreservesReconciliationMarks(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 92)
	car := migrationCar(t, db, 101)
	carID := car.scope.CarID
	migrationExec(t, db, `
		INSERT INTO bank_imports(id, car_id, request_key, request_digest, created_at)
		VALUES (7, ?1, 'reconcile-key', X'01', '2026-01-01');
		INSERT INTO expenses(id, car_id, entry_date, category, amount_kopecks, source, external_transaction_id, created_at, updated_at)
		VALUES (11, ?1, '2026-01-02', 'fuel', 320000, 'tbank', 'op-1', '2026-01-02', '2026-01-02');
		INSERT INTO bank_operations(car_id, batch_id, expense_id, fingerprint, bank, operation_date, operation_time,
			amount_kopecks, merchant, created_expense)
		VALUES (?1, 7, 11, 'op-1', 'tbank', '2026-01-02', '10:00', 320000, 'АЗС', 1);
		UPDATE bank_months SET revision = 9, batch_id = 7 WHERE car_id = ?1 AND month = '2026-01';`, carID)
	checkMark := func(stage string) {
		t.Helper()
		revision := migrationValue[int64](t, db, `
			SELECT revision FROM bank_months WHERE car_id = ? AND month = '2026-01'`, carID)
		batch := migrationValue[sql.NullInt64](t, db, `
			SELECT batch_id FROM bank_months WHERE car_id = ? AND month = '2026-01'`, carID)
		if revision != 9 || !batch.Valid || batch.Int64 != 7 {
			t.Fatalf("%s: revision=%d batch=%+v", stage, revision, batch)
		}
	}
	checkMark("before migration")
	if _, err := provider.UpTo(ctx, 93); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	checkMark("after upgrade")
	if source := migrationValue[string](t, db, "SELECT source FROM expenses WHERE id = 11"); source != "tbank" {
		t.Fatalf("expense source after upgrade = %q", source)
	}
	if _, err := provider.DownTo(ctx, 92); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	checkMark("after downgrade")
	if source := migrationValue[string](t, db, "SELECT source FROM expenses WHERE id = 11"); source != "tbank" {
		t.Fatalf("expense source after downgrade = %q", source)
	}
	if _, err := provider.UpTo(ctx, 93); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	checkMark("after re-upgrade")
}

func TestBankSourcesMigrationNormalizesNewBanksOnDowngrade(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 92)
	car := migrationCar(t, db, 101)
	carID := car.scope.CarID
	if _, err := provider.UpTo(ctx, 93); err != nil {
		t.Fatal(err)
	}
	migrationExec(t, db, `
		INSERT INTO bank_imports(id, car_id, request_key, request_digest, created_at)
		VALUES (8, ?1, 'vtb-key', X'02', '2026-02-01');
		INSERT INTO expenses(id, car_id, entry_date, category, amount_kopecks, source, external_transaction_id, created_at, updated_at)
		VALUES (12, ?1, '2026-02-02', 'fuel', 150000, 'vtb', 'vtb-op', '2026-02-02', '2026-02-02');
		INSERT INTO bank_operations(car_id, batch_id, expense_id, fingerprint, bank, operation_date, operation_time,
			amount_kopecks, merchant, created_expense)
		VALUES
			(?1, 8, 12, 'vtb-op', 'vtb', '2026-02-02', '11:00', 150000, 'ВТБ АЗС', 1),
			(?1, 8, 12, 'vtb-notice', 'notice', '2026-02-02', '11:00', 150000, 'ВТБ АЗС', 0);`, carID)
	if _, err := provider.DownTo(ctx, 92); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if bank := migrationValue[string](t, db, "SELECT bank FROM bank_operations WHERE fingerprint = 'vtb-op'"); bank != "tbank" {
		t.Fatalf("downgraded bank operation = %q", bank)
	}
	if bank := migrationValue[string](t, db, "SELECT bank FROM bank_operations WHERE fingerprint = 'vtb-notice'"); bank != "notice" {
		t.Fatalf("downgraded notice operation = %q", bank)
	}
	if source := migrationValue[string](t, db, "SELECT source FROM expenses WHERE id = 12"); source != "bank" {
		t.Fatalf("downgraded expense source = %q", source)
	}
	if _, err := provider.UpTo(ctx, 93); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	migrationExec(t, db, `
		INSERT INTO expenses(id, car_id, entry_date, category, amount_kopecks, source, external_transaction_id, created_at, updated_at)
		VALUES (13, ?1, '2026-02-03', 'fuel', 120000, 'vtb', 'vtb-op-2', '2026-02-03', '2026-02-03');
		INSERT INTO bank_operations(car_id, batch_id, expense_id, fingerprint, bank, operation_date, operation_time,
			amount_kopecks, merchant, created_expense)
		VALUES (?1, 8, 13, 'vtb-op-2', 'vtb', '2026-02-03', '12:00', 120000, 'ВТБ АЗС', 1);`, carID)
	if bank := migrationValue[string](t, db, "SELECT bank FROM bank_operations WHERE fingerprint = 'vtb-op-2'"); bank != "vtb" {
		t.Fatalf("re-upgraded bank operation = %q", bank)
	}
}

func TestWeeklyDigestMigration(t *testing.T) {
	t.Parallel()
	db, provider := migrationDB(t, 99)
	car := migrationCar(t, db, 101)
	optedOut := migrationCar(t, db, 202)
	weatherOnly := migrationCar(t, db, 303)
	migrationExec(t, db, `UPDATE users SET notify_due_soon = 0, notify_overdue = 0,
		notify_monthly_report = 0, notify_missed_fuel = 0, notify_weather = (id = ?1)
		WHERE id IN (?1, ?2)`, weatherOnly.scope.UserID, optedOut.scope.UserID)
	insertPlanItem(t, car, "ТО", new("2026-12-20"), nil, nil)
	migrationExec(t, db, "UPDATE reminder_schedule SET next_run_at = NULL WHERE car_id = ?", car.scope.CarID)
	if _, err := provider.UpTo(t.Context(), 100); err != nil {
		t.Fatal(err)
	}
	if !migrationValue[bool](t, db, "SELECT notify_weekly_digest FROM users WHERE id = ?", car.scope.UserID) {
		t.Fatal("weekly digest disabled for existing account")
	}
	if migrationValue[bool](t, db, "SELECT notify_weekly_digest FROM users WHERE id = ?", optedOut.scope.UserID) ||
		!migrationValue[bool](t, db, "SELECT notify_weekly_digest FROM users WHERE id = ?", weatherOnly.scope.UserID) {
		t.Fatal("migration did not preserve the all-off preference")
	}
	if next := migrationValue[int64](t, db, "SELECT next_run_at FROM reminder_schedule WHERE car_id = ?", car.scope.CarID); next != 0 {
		t.Fatalf("migration did not wake dormant car: %d", next)
	}
	migrationExec(t, db, "UPDATE reminder_schedule SET next_run_at = 123 WHERE car_id = ?", car.scope.CarID)
	migrationExec(t, db, "UPDATE users SET notify_weekly_digest = 0 WHERE id = ?", car.scope.UserID)
	if next := migrationValue[int64](t, db, "SELECT next_run_at FROM reminder_schedule WHERE car_id = ?", car.scope.CarID); next != 0 {
		t.Fatalf("preference update did not wake car: %d", next)
	}
	migrationExec(t, db, "INSERT INTO weekly_digest_deliveries (car_id, week_key, claimed_at) VALUES (?, '2026-W51', 1)", car.scope.CarID)
	assertMigrationForeignKeys(t, db)
	if _, err := provider.DownTo(t.Context(), 99); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(t.Context(), 100); err != nil {
		t.Fatal(err)
	}
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM weekly_digest_deliveries"); count != 0 {
		t.Fatalf("unexpected deliveries after re-upgrade: %d", count)
	}
}

func TestAIInsightsMigration(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 107)
	car := migrationCar(t, db, 101)
	if _, err := provider.UpTo(ctx, 108); err != nil {
		t.Fatal(err)
	}
	user, err := db.User(ctx, car.scope.UserID)
	if err != nil || user.Notifications.AIInsights {
		t.Fatalf("AI insights must default off: %+v, err=%v", user.Notifications, err)
	}
	if _, err := db.UpdateNotifications(ctx, user.ID, domain.NotificationSettingsPatch{AIInsights: new(true)}); err != nil {
		t.Fatal(err)
	}
	if err := db.SaveAIDigestInsight(ctx, car.scope.CarID, "monthly", "2026-11", "Вывод"); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if _, err := provider.DownTo(ctx, 107); err != nil {
		t.Fatal(err)
	}
	user, err = db.User(ctx, car.scope.UserID)
	if err != nil || !user.Notifications.WeeklyDigest || user.Notifications.AIInsights {
		t.Fatalf("preferences after downgrade: %+v, err=%v", user.Notifications, err)
	}
	if _, err := provider.UpTo(ctx, 108); err != nil {
		t.Fatal(err)
	}
	summary, err := db.GetAIDigestInsight(ctx, car.scope.CarID, "monthly", "2026-11")
	if err != nil || summary != "" {
		t.Fatalf("cache after re-upgrade: %q, err=%v", summary, err)
	}
}
