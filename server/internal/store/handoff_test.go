package store

import (
	"errors"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestWorkshopHandoffsMigrationUpDown(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 134)
	if _, err := provider.DownTo(ctx, 134); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, 136); err != nil {
		t.Fatal(err)
	}
	car := migrationCar(t, db, 99136)
	migrationExec(t, db, `INSERT INTO workshop_handoffs
		(car_id, workshop_name, consent_scope_json, status, estimate_lines_json, approved_lines_json,
		 invoice_lines_json, invoice_ref, idempotency_key, created_at, updated_at)
		VALUES (?, 'PitStop', '{}', 'requested', '[]', '[]', '[]', '', '', '2026-12-27', '2026-12-27')`, car.scope.CarID)
	// Empty invoice refs are exempt from the partial unique index.
	migrationExec(t, db, `INSERT INTO workshop_handoffs
		(car_id, workshop_name, consent_scope_json, status, estimate_lines_json, approved_lines_json,
		 invoice_lines_json, invoice_ref, idempotency_key, created_at, updated_at)
		VALUES (?, 'PitStop', '{}', 'requested', '[]', '[]', '[]', '', '', '2026-12-27', '2026-12-27')`, car.scope.CarID)
	migrationExec(t, db, `UPDATE workshop_handoffs SET invoice_ref = 'INV-1' WHERE id = 1`)
	if _, err := db.DB.ExecContext(ctx, `UPDATE workshop_handoffs SET invoice_ref = 'INV-1' WHERE id = 2`); err == nil {
		t.Fatal("duplicate car/workshop/invoice_ref accepted")
	}
	assertMigrationForeignKeys(t, db)
	if _, err := provider.DownTo(ctx, 134); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, "SELECT 1 FROM workshop_handoffs LIMIT 1"); err == nil {
		t.Fatal("workshop_handoffs survived down migration")
	}
	if _, err := provider.UpTo(ctx, 136); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
}

func TestWorkshopHandoffFlowAndAtomicConfirmation(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 99140)
	ctx := WithActor(t.Context(), car.scope.UserID)
	now := time.Date(2026, 12, 27, 15, 0, 0, 0, time.UTC)

	price := domain.Kopecks(990000)
	handoff, err := car.CreateHandoff(ctx, domain.CreateHandoffInput{
		WorkshopName: "PitStop", ConsentScope: []domain.HandoffConsentField{domain.ConsentSymptoms},
		Symptoms: []string{"oil leak"}, VIN: "WBA5V71000A123456", Plate: "A123BC",
		PrivateNotes: "do not export", HistoricalPriceKopecks: &price,
	}, now)
	if err != nil {
		t.Fatal(err)
	}
	if handoff.Status != domain.HandoffRequested || handoff.ConsentScope.VIN != "" || handoff.ConsentScope.Plate != "" ||
		len(handoff.ConsentScope.Symptoms) != 1 {
		t.Fatalf("unexpected handoff: %+v", handoff)
	}
	if raw := migrationValue[string](t, db, "SELECT consent_scope_json FROM workshop_handoffs WHERE id = ?", handoff.ID); strings.Contains(raw, "do not export") || strings.Contains(raw, "WBA5V71000A123456") || strings.Contains(raw, "990000") {
		t.Fatalf("consent JSON leaked private data: %s", raw)
	}

	lines := []domain.HandoffLine{
		{LineID: "labor", Kind: domain.HandoffLineLabor, Title: "Engine oil & filter service", AmountKopecks: 300000},
		{LineID: "parts", Kind: domain.HandoffLineParts, Title: "Oil and filter", AmountKopecks: 800000},
	}
	handoff, err = car.SubmitHandoffEstimate(ctx, handoff.ID, lines, now)
	if err != nil || handoff.Status != domain.HandoffEstimated || handoff.EstimateTotalKopecks != 1100000 {
		t.Fatalf("estimate: %+v, %v", handoff, err)
	}
	if _, err = car.ApproveHandoff(ctx, handoff.ID, map[string]domain.HandoffLineDecision{"labor": domain.HandoffApprove}, now); err == nil {
		t.Fatal("partial approval accepted")
	}
	handoff, err = car.ApproveHandoff(ctx, handoff.ID, map[string]domain.HandoffLineDecision{
		"labor": domain.HandoffApprove, "parts": domain.HandoffApprove,
	}, now)
	if err != nil || handoff.Status != domain.HandoffApproved || len(handoff.ApprovedLines) != 2 {
		t.Fatalf("approval: %+v, %v", handoff, err)
	}

	invoiceLines := []domain.HandoffLine{
		{LineID: "labor", Kind: domain.HandoffLineLabor, Title: "Engine oil & filter service", AmountKopecks: 350000},
		{LineID: "parts", Kind: domain.HandoffLineParts, Title: "Replacement oil and filter", AmountKopecks: 800000},
		{LineID: "extra", Kind: domain.HandoffLineParts, Title: "Drain plug crush washer", AmountKopecks: 165000},
	}
	handoff, err = car.SubmitHandoffInvoice(ctx, handoff.ID, "KZN-42", invoiceLines, now)
	if err != nil || handoff.Status != domain.HandoffInvoiced || handoff.InvoiceTotalKopecks != 1315000 ||
		handoff.InvoiceVarianceKopecks != 215000 {
		t.Fatalf("invoice: %+v, %v", handoff, err)
	}
	if got := strings.Join(handoff.UnapprovedLineIDs, ","); got != "labor,parts,extra" {
		t.Fatalf("unapproved = %s", got)
	}
	if _, _, err = car.ConfirmHandoff(ctx, handoff.ID, "confirm-1", nil, now); !errors.Is(err, domain.ErrHandoffReapprovalRequired) {
		t.Fatalf("confirm without reapproval = %v", err)
	}
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM service_logs WHERE car_id = ?", car.scope.CarID); count != 0 {
		t.Fatalf("rejected confirmation created %d logs", count)
	}
	confirmation, created, err := car.ConfirmHandoff(ctx, handoff.ID, "confirm-1", handoff.UnapprovedLineIDs, now)
	if err != nil || !created {
		t.Fatalf("confirm: %+v, %v", confirmation, err)
	}
	if confirmation.Handoff.Status != domain.HandoffConfirmed || confirmation.Handoff.ServiceLogID == nil || confirmation.Handoff.ExpenseID == nil ||
		confirmation.Expense == nil || confirmation.Expense.Amount != 1315000 || confirmation.Expense.Category != domain.Service ||
		confirmation.Log.ExpenseID == nil || *confirmation.Log.ExpenseID != confirmation.Expense.ID ||
		confirmation.Log.Kind != domain.LogRepair || confirmation.Log.Title != "Engine oil & filter service; Replacement oil and filter; Drain plug crush washer" ||
		confirmation.Log.Comment != "Workshop ref: KZN-42" || confirmation.Log.DoneDate != "2026-12-27" {
		t.Fatalf("unexpected confirmation: %+v", confirmation)
	}
	for _, table := range []string{"service_logs", "expenses"} {
		if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM "+table+" WHERE car_id = ?", car.scope.CarID); count != 1 {
			t.Fatalf("%s count = %d, want 1", table, count)
		}
	}
	replay, created, err := car.ConfirmHandoff(ctx, handoff.ID, "confirm-1", nil, now)
	if err != nil || created || replay.Handoff.ServiceLogID == nil || *replay.Handoff.ServiceLogID != *confirmation.Handoff.ServiceLogID ||
		replay.Expense == nil || replay.Expense.ID != confirmation.Expense.ID {
		t.Fatalf("replay: %+v, created=%v, err=%v", replay, created, err)
	}
	for _, table := range []string{"service_logs", "expenses"} {
		if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM "+table+" WHERE car_id = ?", car.scope.CarID); count != 1 {
			t.Fatalf("%s count after replay = %d, want 1", table, count)
		}
	}
	if _, _, err = car.ConfirmHandoff(ctx, handoff.ID, "confirm-2", nil, now); !errors.Is(err, domain.ErrHandoffAlreadyConfirmed) {
		t.Fatalf("different key replay = %v", err)
	}

	other := provisionTestCar(t, db, 99141)
	otherCtx := WithActor(t.Context(), other.scope.UserID)
	if _, err = other.Handoff(otherCtx, handoff.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-car handoff read = %v", err)
	}
	if _, _, err = other.ConfirmHandoff(otherCtx, handoff.ID, "confirm-1", nil, now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-car confirm = %v", err)
	}
}

func TestWorkshopHandoffRevokeBlocksConfirmation(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 99142)
	ctx := WithActor(t.Context(), car.scope.UserID)
	now := time.Date(2026, 12, 27, 15, 0, 0, 0, time.UTC)
	handoff, err := car.CreateHandoff(ctx, domain.CreateHandoffInput{WorkshopName: "PitStop"}, now)
	if err != nil {
		t.Fatal(err)
	}
	lines := []domain.HandoffLine{{LineID: "a", Kind: domain.HandoffLineLabor, Title: "Work", AmountKopecks: 100000}}
	if handoff, err = car.SubmitHandoffEstimate(ctx, handoff.ID, lines, now); err != nil {
		t.Fatal(err)
	}
	if handoff, err = car.ApproveHandoff(ctx, handoff.ID, map[string]domain.HandoffLineDecision{"a": domain.HandoffApprove}, now); err != nil {
		t.Fatal(err)
	}
	if handoff, err = car.SubmitHandoffInvoice(ctx, handoff.ID, "INV-R", lines, now); err != nil {
		t.Fatal(err)
	}
	if handoff, err = car.RevokeHandoff(ctx, handoff.ID, now); err != nil || handoff.Status != domain.HandoffRevoked {
		t.Fatalf("revoke: %+v, %v", handoff, err)
	}
	if _, _, err = car.ConfirmHandoff(ctx, handoff.ID, "revoked-key", nil, now); !errors.Is(err, domain.ErrHandoffRevoked) {
		t.Fatalf("confirm after revoke = %v", err)
	}
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM service_logs WHERE car_id = ?", car.scope.CarID); count != 0 {
		t.Fatalf("revoked confirmation created %d logs", count)
	}
}
