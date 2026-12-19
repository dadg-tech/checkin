package botchat

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/access"
	"checkin/server/internal/domain"
)

func TestWarrantyReceiptPrivateChat(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, car, messenger, dir := setupBotTest(t)
	e, _, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{Category: domain.Service, Date: "2023-11-01", Source: domain.Manual, Amount: 90000}, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	const id = "12345678-1234-4321-8123-123456789abc"
	w := domain.WarrantyInput{ExpenseID: &e.ID, Title: "АКБ", Months: 24, StartDate: e.Date}
	if err := car.SaveWarranty(ctx, id, w, "2026-12-11"); err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "гарантия акб"))
	if got := messenger.lastMessage().Text; !strings.Contains(got, "истекла") || !strings.Contains(got, "Чека пока нет") {
		t.Fatal(got)
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	attach := func(name string) {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("PDF "+name), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := car.CreateAttachment(ctx, domain.Attachment{ExpenseID: &e.ID, OriginalName: name, FilePath: name, ContentType: "application/pdf", SizeBytes: 15}); err != nil {
			t.Fatal(err)
		}
	}
	attach("receipt.pdf")
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/warranty акб"))
	if len(messenger.documents) != 1 || !strings.HasPrefix(messenger.documents[0], "777 receipt.pdf") || !strings.HasSuffix(messenger.documents[0], "PDF receipt.pdf") {
		t.Fatalf("receipt: %+v", messenger.documents)
	}
	attach("order.pdf")
	// Expiration must not prevent the owner from opening an existing receipt.
	svc.SetAccess(access.NewGate(car.account, access.Config{OwnerTelegramID: 1}))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/warranty"))
	pick := messenger.lastMessage().Buttons[0][0].CallbackData
	if pick != callbackCarKey(car.scope.CarID)+":warranty:"+id {
		t.Fatal(pick)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, pick))
	buttons := messenger.lastMessage().Buttons
	if len(buttons) != 2 {
		t.Fatalf("file picker: %+v", buttons)
	}
	file := buttons[0][0].CallbackData
	svc.HandleUpdate(ctx, callbackUpdate(888, 888, pick))
	svc.HandleUpdate(ctx, callbackUpdate(888, 888, file))
	svc.HandleUpdate(ctx, callbackUpdate(777, 888, file))
	if len(messenger.documents) != 1 {
		t.Fatal("receipt sent outside owner's private chat")
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, file))
	if len(messenger.documents) != 2 || !strings.Contains(messenger.documents[1], "PDF order.pdf") {
		t.Fatalf("wrong file: %+v", messenger.documents)
	}
	if err := car.DeleteWarranty(ctx, id); err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, file))
	if len(messenger.documents) != 2 {
		t.Fatal("stale button still sent a receipt")
	}
}

func TestWarrantyRadarSymptom(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, car, messenger, _ := setupBotTest(t)
	e, _, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{
		Category: domain.Service, Date: "2026-12-01", Source: domain.Manual, Amount: 90000,
	}, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	const id = "12345678-1234-4321-8123-123456789abc"
	if err := car.SaveWarranty(ctx, id, domain.WarrantyInput{
		ExpenseID: &e.ID, Title: "АКБ", Months: 1, StartDate: e.Date,
	}, "2026-12-11"); err != nil {
		t.Fatal(err)
	}
	prefix := callbackCarKey(car.scope.CarID) + ":"
	now := time.Date(2026, 12, 11, 23, 59, 0, 0, time.UTC)
	svc.clock = func() time.Time { return now }
	for range 2 {
		svc.HandleUpdate(ctx, callbackUpdate(777, 777, prefix+"warranty_sym:"+id))
		now = now.Add(2 * time.Minute)
		if got := messenger.lastMessage().Text; !strings.Contains(got, "Симптом записан") {
			t.Fatal(got)
		}
	}
	var count int
	var note string
	err = car.DB.QueryRowContext(ctx, "SELECT COUNT(*), COALESCE(MAX(note), '') FROM symptoms WHERE car_id = ?", car.scope.CarID).Scan(&count, &note)
	if err != nil || count != 1 || note != "Диагностика по гарантии: АКБ" {
		t.Fatalf("symptoms: %d, %q, %v", count, note, err)
	}
	svc.SetAccess(access.NewGate(car.account, access.Config{OwnerTelegramID: 1}))
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, prefix+"warranty_ok:"+id))
	if got := messenger.lastMessage().Text; !strings.Contains(got, "Отлично!") {
		t.Fatal(got)
	}
}
