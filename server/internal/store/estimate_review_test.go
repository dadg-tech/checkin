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

func TestEstimateAdvicePrioritizesLocalClubPricesWithinChatLimit(t *testing.T) {
	t.Parallel()
	var text strings.Builder
	for i := range 99 {
		fmt.Fprintf(&text, "Работа %d %s 500\n", i, strings.Repeat("🚗", 58))
	}
	text.WriteString("Замена масла 1100")
	club := BMWClubReport{Variant: "G28/320LI/B48", City: "Казань", From: "2025-12-01", To: "2026-11-30", Prices: []ClubPrice{
		{Operation: "engine_oil", City: "", Owners: 20},
		{Operation: "engine_oil", City: "Казань", Owners: 10},
	}}
	advice := estimateAdvice(domain.ParseEstimate(text.String()), ServiceBook{}, nil, "2026-12-10", club)
	if !strings.Contains(advice.Text, "Казань · 10+") || strings.Contains(advice.Text, "все города") || strings.Contains(advice.Text, "выше диапазона") ||
		!strings.Contains(advice.Text, "Ещё строк") || !strings.Contains(advice.Text, "Вопросы мастеру") || len(utf16.Encode([]rune(advice.Text))) > 4096 {
		t.Fatalf("unexpected Telegram report: %s", advice.Text)
	}
	club.Prices = append(club.Prices, ClubPrice{Operation: "engine_oil", Owners: 15, WithMaterials: true, Total: ClubRange{HighKopecks: 110000}})
	for _, amount := range []int{1100, 1200} {
		quote := domain.ParseEstimate(fmt.Sprintf("Замена масла %d", amount))
		result := estimateAdvice(quote, ServiceBook{}, nil, "2026-12-10", club)
		if strings.Contains(result.Text, "выше диапазона") != (amount > 1100) ||
			strings.Contains(strings.Join(result.Questions, " "), "дополнительные работы") != (amount > 1100) {
			t.Fatalf("unexpected price comparison: %s", result.Text)
		}
	}
}

func TestEstimateAdviceUsesLineTotalAndExplicitComposition(t *testing.T) {
	t.Parallel()
	price := ClubPrice{
		Operation: "front_discs", Owners: 10, WithMaterials: true,
		Total:     ClubRange{6_530_000, 6_750_000, 6_980_000},
		Labor:     ClubRange{1_000_000, 1_000_000, 2_000_000},
		Materials: ClubRange{5_130_000, 5_350_000, 5_580_000},
	}
	club := BMWClubReport{Variant: "G30/520I/B48", City: "Казань", From: "2025-12-01", To: "2026-11-30",
		Prices: []ClubPrice{price, {Operation: "front_discs", City: "Казань", Owners: 15, Total: ClubRange{800_000, 900_000, 1_000_000}}}}
	advice := func(quote string) string {
		return estimateAdvice(domain.ParseEstimate(quote), ServiceBook{}, nil, "2026-12-10", club).Text
	}
	const discs = "Замена пары передних дисков без колодок"
	const quote = discs + " с материалами 85 000"
	for _, text := range []string{quote, quote + "\nОсмотр 15000\nИтого 100000"} {
		got := advice(text)
		for _, want := range []string{"85 000", "средняя 67 500", "обычно 65 300", "69 800", "+26%", "по всем городам", "10+ владельцев", "G30/B48", "Работа ·", "Материалы ·"} {
			if !strings.Contains(got, want) || strings.Contains(got, "Казань") {
				t.Fatalf("expected %q in overall comparison: %s", want, got)
			}
		}
	}
	if got := advice(discs + " без материалов 8100"); !strings.Contains(got, "−10%") || !strings.Contains(got, "Казань") || strings.Contains(got, "67 500") {
		t.Fatalf("labor-only: %s", got)
	}
	if got := advice(discs + " 85 000"); strings.Contains(got, "к средней цене") || !strings.Contains(got, "добавьте перед ценой") {
		t.Fatalf("unknown scope: %s", got)
	}
	club.Prices[0].Total.MedianKopecks = 0
	if got := advice(quote); strings.Contains(got, "к средней цене") {
		t.Fatalf("zero median: %s", got)
	}
	club.Prices = club.Prices[1:]
	if got := advice(quote); !strings.Contains(got, "нужны цены от 10") || strings.Contains(got, "Казань") {
		t.Fatalf("unavailable composition: %s", got)
	}
}

func TestEstimateAdviceIncludesMarkupQuestions(t *testing.T) {
	t.Parallel()
	quote := domain.ParseEstimate("Снятие защиты картера 300\nУстановка защиты двигателя 600\nРасходники 1500\nАмортизатор левый 1 шт × 3000\nЗамена ремня под ключ 9000")
	advice := estimateAdvice(quote, ServiceBook{}, nil, "2026-12-17", BMWClubReport{})
	if len(advice.Questions) != 4 {
		t.Fatalf("unexpected questions: %q", advice.Questions)
	}
	for _, flag := range domain.EstimateMarkupFlags(quote) {
		if !strings.Contains(advice.Text, flag.Message) || !strings.Contains(advice.Text, flag.Question) {
			t.Errorf("missing flag %+v in %s", flag, advice.Text)
		}
	}
}
