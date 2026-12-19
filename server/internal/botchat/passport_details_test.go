package botchat

import (
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

func TestBotStructuredPassport(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, messenger, _ := setupBotTest(t)
	price := domain.Kopecks(250000000)
	initial := int64(12345)
	detail := domain.CarPassportDetailsChanges{
		Plate: new("А123ВС77"), Engine: new("B48 <b> & 2.0"), EngineNumber: new("12345679"),
		Trim: new("M Sport"), Color: new("Синий"), ProductionDate: new("2020-02-29"), Country: new("Германия"),
	}
	if err := db.SaveCarPassportDocument(ctx, domain.CarPassport{
		VIN: "WBA3B11000A123456", Items: []domain.CarPassportItem{{Key: "Масло", Value: "5W-30"}},
	}, detail, &domain.CarOwnership{
		PurchaseDate: "2024-03-01", PurchasePriceKopecks: &price,
		InitialOdometerKm: &initial, ReceivedDate: "2024-03-02",
	}, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := db.CreateInsurancePolicy(ctx, domain.InsurancePolicyInput{
		Company: "Альфа & Ко", PolicyNumber: "ААА 001", Kind: domain.InsuranceOSAGO,
		StartDate: "2025-01-01", EndDate: "2026-01-01", PremiumKopecks: &price, Notes: "secret",
	}); err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/car"))
	card := messenger.lastMessage()
	wantParts := []string{
		"<b>Паспорт машины</b>",
		"VIN: <code>WBA3B11000A123456</code>",
		"Госномер: <code>А123ВС77</code>",
		"Двигатель: <code>B48 &lt;b&gt; &amp; 2.0</code>",
		"Номер двигателя: <code>12345679</code>",
		"Комплектация: <code>M Sport</code>",
		"Цвет: <code>Синий</code>",
		"Дата производства: <code>29 февраля 2020</code>",
		"Страна происхождения: <code>Германия</code>",
		"Дата покупки: <code>1 марта 2024</code>",
		"Стоимость покупки: <code>2 500 000 ₽</code>",
		"Начальный пробег: <code>12\u202f345 км</code>",
		"Дата получения: <code>2 марта 2024</code>",
		"Полис ОСАГО: <code>Альфа &amp; Ко ААА 001 · 1 января 2025–1 января 2026 · 2 500 000 ₽</code>",
		"Масло: <code>5W-30</code>",
	}
	for _, part := range wantParts {
		if !strings.Contains(card.Text, part) {
			t.Fatalf("passport missing %q:\n%s", part, card.Text)
		}
	}
	if strings.Contains(card.Text, "secret") {
		t.Fatalf("policy notes leaked into summary: %s", card.Text)
	}
	if !card.HTML || len(card.Buttons) != 14 {
		t.Fatalf("unexpected card: %+v", card)
	}
	if card.Buttons[0][0].CopyText != "WBA3B11000A123456" || card.Buttons[1][0].Text != "Копировать: Госномер" {
		t.Fatalf("unexpected copy buttons: %+v", card.Buttons[:3])
	}
}
