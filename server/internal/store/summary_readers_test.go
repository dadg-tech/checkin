package store

import (
	"context"
	"database/sql"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestSummaryReaders(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	writerLimit := 1
	if db.IsPostgres() {
		writerLimit = db.DB.Stats().MaxOpenConnections
	}
	if err := db.EnableSummaryReaders(ctx); err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	car := provisionTestCar(t, db, 303)
	readers := car.summaryDB()
	if readers == db.DB || readers.Stats().MaxOpenConnections != 2 || writerLimit <= 0 || db.DB.Stats().MaxOpenConnections != writerLimit {
		t.Fatal("unexpected connection limits")
	}
	if _, err := readers.ExecContext(ctx, "DELETE FROM expenses"); err == nil {
		t.Fatal("summary reader accepted a write")
	}
	db.DB.SetMaxOpenConns(1)
	// While the only writer is occupied, both summary paths must still read the
	// committed snapshot. An accidental fallback to DB would time out here.
	tx, err := db.DB.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, `INSERT INTO expenses(car_id,entry_date,category,amount_kopecks,created_at,updated_at)
		VALUES (?,'2026-12-01','parking',10000,'2026-12-01T00:00:00Z','2026-12-01T00:00:00Z')`, car.scope.CarID); err != nil {
		t.Fatal(err)
	}
	check := func(want int) {
		t.Helper()
		summary, recent, err := car.MonthlyOverview(ctx, "2026-12")
		if err != nil {
			t.Fatal(err)
		}
		if len(recent) != want || summary.TotalKopecks.Int64() != int64(want*10000) {
			t.Fatalf("want %d rows, got %d, total %v", want, len(recent), summary.TotalKopecks)
		}
	}
	check(0)
	if _, err := car.SummaryForPeriod(ctx, "2026-12", domain.SummaryYear); err != nil {
		t.Fatal(err)
	}
	if _, err := car.MonthlyExpenses(ctx, time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)); err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.Maintenance(ctx, "2026-12-01"); err != nil {
		t.Fatal(err)
	}
	opts := &sql.TxOptions{ReadOnly: true}
	if db.IsPostgres() {
		opts.Isolation = sql.LevelRepeatableRead
	}
	snapshot, err := readers.BeginTx(ctx, opts)
	if err != nil {
		t.Fatal(err)
	}
	defer snapshot.Rollback()
	count := func() int {
		var n int
		if err := snapshot.QueryRowContext(ctx, "SELECT count(*) FROM expenses").Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	if count() != 0 {
		t.Fatal("dirty read")
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	check(1)
	if count() != 0 {
		t.Fatal("snapshot changed after concurrent commit")
	}
	if err := snapshot.Rollback(); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	if readers.PingContext(ctx) == nil || db.DB.PingContext(ctx) == nil {
		t.Fatal("store close leaked a pool")
	}
}
