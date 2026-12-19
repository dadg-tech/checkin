package botchat

import (
	"strings"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/intake"
	"checkin/server/internal/store"
	"github.com/go-telegram/bot/models"
)

func TestPaidWorkOrderDiffersFromAgreedEstimate(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	quote := "Замена масла 2000\nЗамена передних колодок 4000\nИтого 6000"
	if _, _, err := db.SaveEstimate(store.WithActor(ctx, db.scope.UserID), store.SaveEstimateInput{Text: quote}, "agreed"); err != nil {
		t.Fatal(err)
	}
	order := strings.Join([]string{
		"Заказ-наряд № 17",
		"Замена масла ДВС 2500",
		"Передние колодки 4000",
		"Диагностика подвески 1500",
		"<script>alert(1)</script> 500",
		"Итого 8500",
	}, "\n")
	svc.SetIntake(intake.NewEngine(transcript(order), nil, nil))
	photo := textUpdate(777, 777, "")
	photo.Message.ID = 901
	photo.Message.Photo = []models.PhotoSize{{FileID: "order"}}
	msg.files["order"] = albumJPEG(0)
	svc.HandleUpdate(ctx, photo)
	card := msg.lastMessage()
	if !card.HTML || !strings.Contains(card.Text, "Смета и оплаченный наряд") ||
		!strings.Contains(card.Text, "Переплата") || !strings.Contains(card.Text, "2 500 ₽") ||
		!strings.Contains(card.Text, "Замена моторного масла") ||
		!strings.Contains(card.Text, "Новые позиции") ||
		!strings.Contains(card.Text, "Диагностика подвески") ||
		!strings.Contains(card.Text, "&lt;script&gt;") || strings.Contains(card.Text, "<script>") {
		t.Fatalf("paid diff: %s", card.Text)
	}

	fuel := textUpdate(777, 777, "бензин 2400")
	fuel.Message.ID = 902
	svc.HandleUpdate(ctx, fuel)
	if strings.Contains(msg.lastMessage().Text, "Смета и оплаченный наряд") {
		t.Fatalf("fuel used the service diff: %s", msg.lastMessage().Text)
	}
}

func TestPaidWorkOrderWithoutEstimateStaysQuiet(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	if err := db.account.GrantWhitelist(ctx, 777); err != nil {
		t.Fatal(err)
	}
	otherScope, err := db.account.CreateCar(ctx, db.scope.UserID, "Вторая")
	if err != nil {
		t.Fatal(err)
	}
	other := db.account.ForCar(domain.CarScope{UserID: db.scope.UserID, CarID: otherScope.ID})
	if _, _, err := other.SaveEstimate(store.WithActor(ctx, db.scope.UserID), store.SaveEstimateInput{Text: "Замена масла 2000\nИтого 2000"}, "other"); err != nil {
		t.Fatal(err)
	}
	svc.SetIntake(intake.NewEngine(transcript("Заказ-наряд\nЗамена масла 2500\nИтого 2500"), nil, nil))
	photo := textUpdate(777, 777, "")
	photo.Message.ID = 903
	photo.Message.Photo = []models.PhotoSize{{FileID: "order"}}
	msg.files["order"] = albumJPEG(0)
	svc.HandleUpdate(ctx, photo)
	if strings.Contains(msg.lastMessage().Text, "Смета и оплаченный наряд") {
		t.Fatalf("another car's estimate leaked: %s", msg.lastMessage().Text)
	}
}
