package botchat

import (
	"net/url"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestRecommendationCardActions(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	due := "2026-12-01"
	if _, err := db.CreateMaintenance(ctx, domain.MaintenanceItem{Kind: domain.MaintenanceService, Title: "Масло", DueDate: &due}, "2026-11-01"); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 11, 14, 0, 0, 0, time.UTC)
	list, err := db.Recommendations(ctx, now)
	if err != nil || len(list.Items) == 0 {
		t.Fatalf("recommendations = %+v, %v", list, err)
	}
	rec := list.Items[0]
	token := domain.RecommendationToken(rec.Key)
	prefix := callbackCarKey(db.scope.CarID) + ":rec:"
	view := callbackUpdate(777, 777, prefix+"view:"+token)
	view.CallbackQuery.Message.Message.ID = 77
	svc.HandleUpdate(ctx, view)
	card := msg.lastMessage()
	if !card.HTML || !strings.Contains(card.Text, "Масло") || !strings.Contains(card.Text, "просрочено") {
		t.Fatalf("card = %+v", card)
	}
	if callbackForText(card, "Выполнено") == "" || callbackForText(card, "Напомнить позже") == "" || callbackForText(card, "Неактуально") == "" {
		t.Fatalf("missing recommendation actions: %+v", card.Buttons)
	}
	done := callbackUpdate(777, 777, prefix+"done:"+token)
	done.CallbackQuery.Message.Message.ID = 77
	svc.HandleUpdate(ctx, done)
	if got := msg.lastMessage().Text; !strings.Contains(got, "Отмечено как выполненное") {
		t.Fatalf("confirmation = %q", got)
	}
	after, err := db.Recommendations(ctx, now)
	if err != nil || len(after.Items) != 0 {
		t.Fatalf("after done = %+v, %v", after, err)
	}
	stale := callbackUpdate(777, 777, prefix+"done:"+token)
	stale.CallbackQuery.Message.Message.ID = 77
	svc.HandleUpdate(ctx, stale)
	if len(msg.callbacks) == 0 || msg.callbacks[len(msg.callbacks)-1] != "Рекомендация уже неактуальна." {
		t.Fatalf("stale callback answer = %+v", msg.callbacks)
	}
}

func TestRecommendationLinksOpenPassportForInsuranceAndWarranty(t *testing.T) {
	base, err := url.Parse("https://garage.example")
	if err != nil {
		t.Fatal(err)
	}
	session := &chatSession{Service: &Service{publicURL: base}, active: domain.CarOption{ID: 7}}
	for _, rec := range []domain.Recommendation{
		{TargetType: "insurance"}, {TargetType: "warranty"},
	} {
		link := session.recommendationLink(rec)
		if !strings.Contains(link, "car=7") || !strings.Contains(link, "action=passport") {
			t.Fatalf("%s link = %q", rec.TargetType, link)
		}
	}
	if link := session.recommendationLink(domain.Recommendation{TargetType: "maintenance", TargetID: 42}); !strings.Contains(link, "item=42") || !strings.Contains(link, "tab=maintenance") {
		t.Fatalf("maintenance link = %q", link)
	}
}
