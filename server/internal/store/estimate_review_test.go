package store

import (
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"
	"unicode/utf16"

	"checkin/server/internal/domain"
)

func TestEstimateAdviceUsesPrivateHistoryAndVisitWarranty(t *testing.T) {
	t.Parallel()
	db, car, ctx := setupIntakeTest(t)
	ctx = WithActor(ctx, car.scope.UserID)
	order := orderForTest(t, ctx, car)
	order.Works[0].Title = "Сервис по регламенту"
	order.Works[0].PriceBreakdown = &PriceBreakdown{Operation: "engine_oil", LaborKopecks: 200000, MaterialsKopecks: 3000001}
	order.Works[0].Parts = []PartInput{{Name: "Масляный фильтр", SKU: "HU 816 X", Zone: "engine"}}
	order.Warranty = &WorkOrderWarranty{Title: "Заказ-наряд от 10.09.2026", Months: 12}
	if _, _, err := car.CommitWorkOrder(ctx, order, "confirmed", visitDay); err != nil {
		t.Fatal(err)
	}
	before, err := car.ServiceBook(ctx)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 10, 12, 0, 0, 0, 0, time.UTC)
	const quote = "Замена масла 2000\nФильтр HU 816 X 500\nИтого 2800"
	review, err := car.ReviewEstimate(ctx, quote, now)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"В истории", "гарантия", "артикул ставили", "Разница", "повторить", "по гарантии"} {
		if !strings.Contains(review.Text, want) {
			t.Errorf("missing %s in %s", want, review.Text)
		}
	}
	if questions := strings.Join(review.Questions, " "); strings.Contains(questions, "HU 816 X") || strings.Contains(questions, order.Warranty.Title) {
		t.Fatalf("private data in questions: %s", questions)
	}
	exact, err := car.ReviewEstimate(ctx, "Сервис по регламенту 1500", now)
	if err != nil || !strings.Contains(exact.Text, "В истории") {
		t.Fatalf("custom title not found: %+v, %v", exact, err)
	}
	after, err := car.ServiceBook(ctx)
	if err != nil || !reflect.DeepEqual(before, after) {
		t.Fatalf("estimate modified service history: %v", err)
	}
	migrationExec(t, db, "UPDATE installed_parts SET manufacturer = 'Brand-A' WHERE car_id = ?", car.scope.CarID)
	for _, brand := range []string{"Brand-A", "Brand-B", ""} {
		brandReview, err := car.ReviewEstimate(ctx, "Фильтр "+brand+" HU 816 X 500", now)
		if err != nil || strings.Contains(brandReview.Text, "артикул ставили") != (brand == "Brand-A") {
			t.Fatalf("brand %q: %+v, %v", brand, brandReview, err)
		}
	}
	other := secondIntakeCar(t, db, car)
	fresh, err := other.ReviewEstimate(ctx, quote, now)
	if err != nil || strings.Contains(fresh.Text, "В истории") || strings.Contains(fresh.Text, "гарантия") || strings.Contains(fresh.Text, "артикул ставили") {
		t.Fatalf("cross-car disclosure: %+v %v", fresh, err)
	}
}

func TestEstimateAdviceStaysWithinChatLimit(t *testing.T) {
	t.Parallel()
	var text strings.Builder
	for i := range 99 {
		fmt.Fprintf(&text, "Работа %d %s 500\n", i, strings.Repeat("🚗", 58))
	}
	text.WriteString("Замена масла 1100")
	advice := estimateAdvice(domain.ParseEstimate(text.String()), ServiceBook{}, nil, "2026-12-10")
	if !strings.Contains(advice.Text, "Ещё строк") || !strings.Contains(advice.Text, "Вопросы мастеру") || len(utf16.Encode([]rune(advice.Text))) > 4096 {
		t.Fatalf("unexpected Telegram report: %s", advice.Text)
	}
}

func TestEstimateAdviceIncludesMarkupQuestions(t *testing.T) {
	t.Parallel()
	quote := domain.ParseEstimate("Снятие защиты картера 300\nУстановка защиты двигателя 600\nРасходники 1500\nАмортизатор левый 1 шт × 3000\nЗамена ремня под ключ 9000")
	advice := estimateAdvice(quote, ServiceBook{}, nil, "2026-12-17")
	if len(advice.Questions) != 4 {
		t.Fatalf("unexpected questions: %q", advice.Questions)
	}
	for _, flag := range domain.EstimateMarkupFlags(quote) {
		if !strings.Contains(advice.Text, flag.Message) || !strings.Contains(advice.Text, flag.Question) {
			t.Errorf("missing flag %+v in %s", flag, advice.Text)
		}
	}
}
