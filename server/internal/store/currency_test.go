package store

import "testing"

func TestLedgerMigration(t *testing.T) {
	db, provider := migrationDB(t, 109)
	ctx := t.Context()
	car := migrationCar(t, db, 101)
	migrationExec(t, db, `INSERT INTO expenses(car_id,entry_date,category,amount_kopecks,created_at,updated_at) VALUES (?, '2026-01-01','other',113,'','')`, car.scope.CarID)
	if _, err := provider.UpTo(ctx, 110); err != nil {
		t.Fatal(err)
	}
	if got := migrationValue[int](t, db, `SELECT count(*) FROM expenses e JOIN cars c ON c.id=e.car_id WHERE c.currency='RUB' AND ledger_currency='RUB' AND exchange_json IS NULL AND amount_kopecks=113`); got != 1 {
		t.Fatal("legacy expense changed")
	}
	if _, err := provider.DownTo(ctx, 109); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, 110); err != nil {
		t.Fatal(err)
	}
	foreign := migrationCar(t, db, 102)
	migrationExec(t, db, `UPDATE cars SET currency='USD' WHERE id=?`, foreign.scope.CarID)
	if err := foreign.JoinBMWClub(ctx, BMWClubConsent{true, "G28/320LI/B48", ""}); err == nil {
		t.Fatal("foreign ledger joined RUB price cohort")
	}
	if _, err := provider.DownTo(ctx, 109); err == nil {
		t.Fatal("downgrade erased foreign ledger")
	}
	if code, err := foreign.Currency(ctx); err != nil || code != "USD" {
		t.Fatalf("currency after failed downgrade = %q, %v", code, err)
	}
	assertMigrationForeignKeys(t, db)
}
