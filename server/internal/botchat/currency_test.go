package botchat

import (
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

func TestTelegramNonRubleLedger(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, messenger, _ := setupBotTest(t)
	if _, err := db.account.DB.ExecContext(ctx, "UPDATE cars SET currency='EUR' WHERE id=?", db.scope.CarID); err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "мойка 12,50"))
	if got := messenger.lastMessage().Text; !strings.Contains(got, expenseInApp) {
		t.Fatalf("expense guidance = %q", got)
	}
	if rows := readBotExpenses(t, db.CarStore); len(rows) != 0 {
		t.Fatalf("unexpected expense: %+v", rows)
	}

	e := domain.Expense{
		Category: domain.Wash, Amount: 1250, LedgerCurrency: "EUR",
		Date: svc.clock().Format("2006-01-02"), Source: domain.Manual,
	}
	if _, _, err := db.CreateExpenseWithTemplate(ctx, e, "", nil); err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "расходы"))
	if got := messenger.lastMessage().Text; !strings.Contains(got, "12,50 EUR") || strings.Contains(got, "₽") {
		t.Fatalf("expense presentation = %q", got)
	}

	svc.HandleUpdate(ctx, textUpdate(777, 777, "пробег 12345"))
	car, err := db.Car(ctx)
	if err != nil || car.OdometerKm != 12345 {
		t.Fatalf("odometer = %d, error = %v", car.OdometerKm, err)
	}
}
