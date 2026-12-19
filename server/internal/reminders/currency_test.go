package reminders

import (
	"math/big"
	"strings"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func TestNonRubleReminderFormatting(t *testing.T) {
	t.Parallel()
	car := domain.Car{ID: 1, Currency: "EUR"}
	amount := domain.Kopecks(1250)
	due := "2027-01-02"
	maintenance := reminderText(domain.MaintenanceItem{ExpectedAmountKopecks: &amount}, car, "2026-12-20")
	weekly := weeklyDigestText(&store.WeeklyDigest{WeekSpendKopecks: big.NewInt(1250)}, nil, car.Currency)
	recurring := recurringTemplateMessage(car, domain.ExpenseTemplate{NextDueDate: &due, Amount: &amount}, true)
	for _, msg := range []string{maintenance, weekly, recurring.Text} {
		if !strings.Contains(msg, "12,50 EUR") || strings.Contains(msg, "₽") {
			t.Errorf("unexpected reminder: %q", msg)
		}
	}
	if len(recurring.Buttons) != 1 || len(recurring.Buttons[0]) != 1 ||
		!strings.Contains(recurring.Buttons[0][0].CallbackData, ":skip:") {
		t.Errorf("unexpected recurring payment actions: %+v", recurring.Buttons)
	}
}
