package store

import (
	"strings"
	"testing"
)

func assertAuditQueryPlans(t *testing.T, db *Store) {
	t.Helper()
	for _, tc := range []struct {
		name, query string
		args        []any
		want        []string
	}{
		{"recent_deliveries", recentReminderDeliveries, []any{1}, []string{
			"SEARCH d USING INDEX reminder_deliveries_car_id_desc_idx (car_id=?)",
		}},
		{"confirmed_visit", mapPaymentsSQL(false), []any{1}, []string{
			"SEARCH b USING INDEX telegram_intake_batches_car_expense_confirmed_idx (car_id=? AND expense_id=?)",
		}},
		{"import_date_amount", importDateMatchQuery(false, 1), []any{1, "2024-01-01", 500}, []string{
			"SEARCH e USING INDEX expenses_import_date_amount_idx (car_id=? AND entry_date=? AND amount_kopecks=?)",
		}},
		{"import_external_id", importExternalMatchQuery(1), []any{1, "bank", "test"}, []string{
			"SEARCH e USING INDEX expenses_external_idx (car_id=? AND source=? AND external_transaction_id=?)",
			"SEARCH e USING INDEX expenses_legacy_external_idx (car_id=? AND source=? AND <expr>=?)",
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rows, err := db.DB.QueryContext(t.Context(), "EXPLAIN QUERY PLAN "+tc.query, tc.args...)
			if err != nil {
				t.Fatal(err)
			}
			defer rows.Close()
			var plan strings.Builder
			for rows.Next() {
				var id, parent, unused int
				var detail string
				if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
					t.Fatal(err)
				}
				t.Log(detail)
				plan.WriteString(detail + "\n")
				if strings.Contains(detail, "TEMP B-TREE") {
					t.Errorf("unexpected temporary sort: %s", detail)
				}
			}
			if err := rows.Err(); err != nil {
				t.Fatal(err)
			}
			for _, want := range tc.want {
				if !strings.Contains(plan.String(), want) {
					t.Errorf("query plan does not include %q", want)
				}
			}
		})
	}
}

func TestAuditQueryIndexes(t *testing.T) {
	t.Parallel()
	db, provider := migrationDB(t, 87)
	ctx := t.Context()
	if _, err := provider.UpTo(ctx, 88); err != nil {
		t.Fatal(err)
	}
	// Run contemporary ledger queries against the historical schema under test.
	if _, err := provider.ApplyVersion(ctx, 110, true); err != nil {
		t.Fatal(err)
	}
	t.Run("migration_88", func(t *testing.T) {
		assertAuditQueryPlans(t, db)
	})

	if _, err := provider.ApplyVersion(ctx, 110, false); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.DownTo(ctx, 87); err != nil {
		t.Fatal(err)
	}
	if count := migrationValue[int](t, db, `SELECT count(*) FROM sqlite_schema WHERE name IN (
		'reminder_deliveries_car_id_desc_idx', 'telegram_intake_batches_car_expense_confirmed_idx', 'expenses_legacy_external_idx', 'expenses_import_date_amount_idx')`); count != 0 {
		t.Fatalf("rollback left %d audit indexes", count)
	}

	t.Run("head_schema", func(t *testing.T) {
		headDB := openStoreForCarTest(t)
		assertAuditQueryPlans(t, headDB)
	})
}
