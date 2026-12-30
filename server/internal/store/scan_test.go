package store

import (
	"context"
	"database/sql"
	"errors"
	"testing"
)

type scanTestRow struct {
	ID   int64  `db:"id"`
	Name string `db:"name"`
}

func TestScanOne(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	db := openStoreForCarTest(t)

	row, err := scanOne[scanTestRow](ctx, db.DB, `SELECT 7 AS id, 'alice' AS name`)
	if err != nil {
		t.Fatalf("scanOne: %v", err)
	}
	if row.ID != 7 || row.Name != "alice" {
		t.Fatalf("unexpected row: %+v", row)
	}

	_, err = scanOne[scanTestRow](ctx, db.DB, `SELECT 7 AS id, 'alice' AS name WHERE 1 = 0`)
	if !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound, got %v", err)
	}
	if errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("no-row error must be mapped to ErrNotFound, got %v", err)
	}
}

func TestScanAll(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	db := openStoreForCarTest(t)

	empty, err := scanAll[scanTestRow](ctx, db.DB, `SELECT 7 AS id, 'alice' AS name WHERE 1 = 0`)
	if err != nil {
		t.Fatalf("scanAll empty: %v", err)
	}
	if empty == nil || len(empty) != 0 {
		t.Fatalf("expected non-nil empty slice, got %#v", empty)
	}

	rows, err := scanAll[scanTestRow](ctx, db.DB, `SELECT 1 AS id, 'a' AS name UNION ALL SELECT 2 AS id, 'b' AS name ORDER BY id`)
	if err != nil {
		t.Fatalf("scanAll: %v", err)
	}
	if len(rows) != 2 || rows[0].ID != 1 || rows[0].Name != "a" || rows[1].ID != 2 || rows[1].Name != "b" {
		t.Fatalf("unexpected rows: %+v", rows)
	}
}

func TestJSONColumnScan(t *testing.T) {
	t.Parallel()

	type payload struct {
		A string `json:"a"`
		B int    `json:"b"`
	}

	cases := []struct {
		name      string
		src       any
		wantValid bool
		wantErr   bool
		want      payload
	}{
		{name: "nil", src: nil, wantValid: false},
		{name: "empty string", src: "", wantValid: false},
		{name: "empty bytes", src: []byte{}, wantValid: false},
		{name: "null string", src: "null", wantValid: false},
		{name: "padded null bytes", src: []byte("  null  "), wantValid: false},
		{name: "string", src: `{"a":"x","b":2}`, wantValid: true, want: payload{A: "x", B: 2}},
		{name: "bytes", src: []byte(`{"a":"y","b":3}`), wantValid: true, want: payload{A: "y", B: 3}},
		{name: "invalid string", src: `{"a":`, wantErr: true},
		{name: "invalid bytes", src: []byte(`not-json`), wantErr: true},
		{name: "unsupported type", src: int64(1), wantErr: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var col jsonColumn[payload]
			err := col.Scan(tc.src)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("expected error scanning %#v", tc.src)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if col.Valid != tc.wantValid {
				t.Fatalf("Valid = %v, want %v", col.Valid, tc.wantValid)
			}
			if col.Value != tc.want {
				t.Fatalf("Value = %+v, want %+v", col.Value, tc.want)
			}
		})
	}
}

func TestExpenseRowToDomain(t *testing.T) {
	t.Parallel()

	row := expenseRow{
		ID:             42,
		Date:           "2026-12-01",
		Category:       "fuel",
		LedgerCurrency: "RUB",
		Amount:         1000,
		IsFullTank:     true,
		TankStatus:     "full",
		DatePrecision:  "day",
		Source:         "manual",
		CreatedAt:      "2026-12-01T10:00:00Z",
		UpdatedAt:      "2026-12-01T10:00:00Z",
	}
	expense, err := row.toDomain()
	if err != nil {
		t.Fatalf("toDomain: %v", err)
	}
	if expense.ID != 42 || expense.Amount != 1000 || expense.LineItems == nil || expense.Links == nil {
		t.Fatalf("unexpected expense: %+v", expense)
	}
	if len(expense.LineItems) != 0 || len(expense.Links) != 0 {
		t.Fatalf("expected empty slices, got %+v / %+v", expense.LineItems, expense.Links)
	}
}
