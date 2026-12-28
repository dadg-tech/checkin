package domain

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func TestCreateHandoffConsentScoping(t *testing.T) {
	t.Parallel()
	price := Kopecks(1234500)
	consent, err := ValidateCreateHandoff(CreateHandoffInput{
		WorkshopName: "  PitStop  ", ConsentScope: []HandoffConsentField{ConsentVehicleModelHint, ConsentSymptoms},
		VehicleModelHint: "BMW G20", VIN: "WBA5V71000A123456", Plate: "A123BC", Symptoms: []string{" oil leak "},
		SelectedTasks: []string{"oil"}, PrivateNotes: "secret private note", HistoricalPriceKopecks: &price,
	})
	if err != nil {
		t.Fatal(err)
	}
	if consent.ModelHint != "BMW G20" || len(consent.Symptoms) != 1 || consent.Symptoms[0] != "oil leak" {
		t.Fatalf("unexpected consent: %+v", consent)
	}
	if consent.VIN != "" || consent.Plate != "" || consent.SelectedTasks != nil {
		t.Fatalf("unscoped fields leaked: %+v", consent)
	}
	raw, err := json.Marshal(consent)
	if err != nil {
		t.Fatal(err)
	}
	for _, forbidden := range []string{"WBA5V71000A123456", "A123BC", "secret private note", "1234500"} {
		if strings.Contains(string(raw), forbidden) {
			t.Fatalf("consent JSON leaked %q: %s", forbidden, raw)
		}
	}
	optedIn, err := ValidateCreateHandoff(CreateHandoffInput{
		WorkshopName: "PitStop", ConsentScope: []HandoffConsentField{ConsentVIN, ConsentPlate},
		VIN: "WBA5V71000A123456", Plate: "A123BC",
	})
	if err != nil || optedIn.VIN != "WBA5V71000A123456" || optedIn.Plate != "A123BC" {
		t.Fatalf("opted-in VIN/plate missing: %+v, %v", optedIn, err)
	}
	if _, err = ValidateCreateHandoff(CreateHandoffInput{WorkshopName: "PitStop", ConsentScope: []HandoffConsentField{"unknown"}}); err == nil {
		t.Fatal("unknown consent field accepted")
	}
}

func TestDecideHandoffLinesRequiresExplicitDecision(t *testing.T) {
	t.Parallel()
	lines := []HandoffLine{
		{LineID: "labor", Kind: HandoffLineLabor, Title: "Замена масла", AmountKopecks: 200000},
		{LineID: "parts", Kind: HandoffLineParts, Title: "Фильтр", AmountKopecks: 150000},
	}
	if _, err := DecideHandoffLines(lines, map[string]HandoffLineDecision{"labor": HandoffApprove}); err == nil {
		t.Fatal("missing decision accepted")
	}
	if _, err := DecideHandoffLines(lines, map[string]HandoffLineDecision{"labor": "maybe", "parts": HandoffReject}); err == nil {
		t.Fatal("invalid decision accepted")
	}
	approved, err := DecideHandoffLines(lines, map[string]HandoffLineDecision{"labor": HandoffApprove, "parts": HandoffDefer})
	if err != nil || len(approved) != 1 || approved[0].LineID != "labor" {
		t.Fatalf("approved = %+v, err = %v", approved, err)
	}
	none, err := DecideHandoffLines(lines, map[string]HandoffLineDecision{"labor": HandoffReject, "parts": HandoffReject})
	if err != nil || len(none) != 0 {
		t.Fatalf("all-rejected = %+v, err = %v", none, err)
	}
}

func TestValidateHandoffLines(t *testing.T) {
	t.Parallel()
	cases := [][]HandoffLine{
		nil,
		{{LineID: "", Kind: HandoffLineLabor, Title: "Work", AmountKopecks: 100}},
		{{LineID: "a", Kind: "other", Title: "Work", AmountKopecks: 100}},
		{{LineID: "a", Kind: HandoffLineLabor, Title: "", AmountKopecks: 100}},
		{{LineID: "a", Kind: HandoffLineLabor, Title: "Work", AmountKopecks: -1}},
		{{LineID: "a", Kind: HandoffLineLabor, Title: "Work", AmountKopecks: 100}, {LineID: "a", Kind: HandoffLineParts, Title: "Part", AmountKopecks: 50}},
	}
	for _, lines := range cases {
		if _, err := ValidateHandoffLines(lines); err == nil {
			t.Fatalf("invalid lines accepted: %+v", lines)
		}
	}
	total, err := ValidateHandoffLines([]HandoffLine{
		{LineID: "a", Kind: HandoffLineLabor, Title: "Work", AmountKopecks: 100},
		{LineID: "b", Kind: HandoffLineParts, Title: "Part", AmountKopecks: 50},
	})
	if err != nil || total != 150 {
		t.Fatalf("total = %d, err = %v", total, err)
	}
}

func TestUnapprovedInvoiceLinesDetectAddRepriceReplace(t *testing.T) {
	t.Parallel()
	approved := []HandoffLine{
		{LineID: "labor", Kind: HandoffLineLabor, Title: "Замена масла", AmountKopecks: 200000},
		{LineID: "filter", Kind: HandoffLineParts, Title: "Фильтр", AmountKopecks: 100000},
		{LineID: "washer", Kind: HandoffLineParts, Title: "Прокладка", AmountKopecks: 50000},
	}
	invoice := []HandoffLine{
		approved[0],
		{LineID: "filter", Kind: HandoffLineParts, Title: "Фильтр", AmountKopecks: 120000},
		{LineID: "washer", Kind: HandoffLineParts, Title: "Прокладка новая", AmountKopecks: 50000},
		{LineID: "extra", Kind: HandoffLineParts, Title: "Дополнительно", AmountKopecks: 30000},
	}
	got := UnapprovedInvoiceLineIDs(approved, invoice)
	want := []string{"filter", "washer", "extra"}
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("unapproved = %v, want %v", got, want)
	}
	if none := UnapprovedInvoiceLineIDs(approved, approved); len(none) != 0 {
		t.Fatalf("unchanged invoice flagged: %v", none)
	}
}

func TestValidateHandoffConfirmation(t *testing.T) {
	t.Parallel()
	base := Handoff{
		Status:        HandoffInvoiced,
		InvoiceRef:    "INV-1",
		ApprovedLines: []HandoffLine{{LineID: "a", Kind: HandoffLineLabor, Title: "Work", AmountKopecks: 100}},
		InvoiceLines:  []HandoffLine{{LineID: "a", Kind: HandoffLineLabor, Title: "Work", AmountKopecks: 150}},
	}
	digest := HandoffInvoiceDigest(base.InvoiceRef, base.InvoiceLines)
	if err := ValidateHandoffConfirmation(base, nil, digest); !errors.Is(err, ErrHandoffReapprovalRequired) {
		t.Fatalf("reprice without acceptance = %v", err)
	}
	if err := ValidateHandoffConfirmation(base, []string{"a"}, "sha256:stale"); !errors.Is(err, ErrHandoffInvoiceChanged) {
		t.Fatalf("stale digest = %v", err)
	}
	if err := ValidateHandoffConfirmation(base, []string{"a"}, ""); !errors.Is(err, ErrHandoffInvoiceChanged) {
		t.Fatalf("missing digest = %v", err)
	}
	if err := ValidateHandoffConfirmation(base, []string{"a"}, digest); err != nil {
		t.Fatalf("accepted reprice = %v", err)
	}
	revoked := base
	revoked.Status = HandoffRevoked
	if err := ValidateHandoffConfirmation(revoked, []string{"a"}, digest); !errors.Is(err, ErrHandoffRevoked) {
		t.Fatalf("revoked = %v", err)
	}
	confirmed := base
	confirmed.Status = HandoffConfirmed
	if err := ValidateHandoffConfirmation(confirmed, []string{"a"}, digest); !errors.Is(err, ErrHandoffAlreadyConfirmed) {
		t.Fatalf("confirmed = %v", err)
	}
	noInvoice := base
	noInvoice.Status = HandoffApproved
	if err := ValidateHandoffConfirmation(noInvoice, []string{"a"}, digest); !errors.Is(err, ErrHandoffConflict) {
		t.Fatalf("approval without invoice = %v", err)
	}
	zero := base
	zero.InvoiceLines = []HandoffLine{{LineID: "a", Kind: HandoffLineLabor, Title: "Work", AmountKopecks: 0}}
	zero.ApprovedLines = zero.InvoiceLines
	if err := ValidateHandoffConfirmation(zero, nil, HandoffInvoiceDigest(zero.InvoiceRef, zero.InvoiceLines)); err == nil {
		t.Fatal("zero invoice accepted")
	}
	stale := base
	stale.InvoiceLines = []HandoffLine{{LineID: "a", Kind: HandoffLineLabor, Title: "Work", AmountKopecks: 900}}
	if err := ValidateHandoffConfirmation(stale, []string{"a"}, digest); !errors.Is(err, ErrHandoffInvoiceChanged) {
		t.Fatalf("repriced line with old digest = %v", err)
	}
	if HandoffInvoiceDigest(base.InvoiceRef, base.InvoiceLines) == HandoffInvoiceDigest(stale.InvoiceRef, stale.InvoiceLines) {
		t.Fatal("digest did not change with price")
	}
}

func TestHandoffServiceLogInput(t *testing.T) {
	t.Parallel()
	handoff := Handoff{
		InvoiceRef: " KZN-42 ",
		InvoiceLines: []HandoffLine{
			{LineID: "a", Kind: HandoffLineLabor, Title: "Engine oil", AmountKopecks: 350000},
			{LineID: "b", Kind: HandoffLineParts, Title: "Filter", AmountKopecks: 120000},
		},
	}
	input := HandoffServiceLogInput(handoff, "2026-12-27")
	if input.Kind != LogRepair || input.Title != "Engine oil; Filter" || input.DoneDate != "2026-12-27" ||
		input.Amount == nil || *input.Amount != 470000 || input.ExpenseCategory == nil || *input.ExpenseCategory != Service ||
		input.Comment != "Workshop ref: KZN-42" {
		t.Fatalf("unexpected service log input: %+v", input)
	}
	long := make([]HandoffLine, 0, 10)
	for i := 0; i < 10; i++ {
		long = append(long, HandoffLine{LineID: string(rune('a' + i)), Kind: HandoffLineLabor, Title: strings.Repeat("x", 40), AmountKopecks: 1})
	}
	if title := HandoffServiceLogInput(Handoff{InvoiceLines: long}, "2026-12-27").Title; len([]rune(title)) != 120 {
		t.Fatalf("title length = %d", len([]rune(title)))
	}
}

func TestEstimateDuplicateWork(t *testing.T) {
	t.Parallel()
	estimate := ParseEstimate("Замена масла 8500\nЗамена тормозных колодок 12000")
	logs := []ServiceLog{
		{ID: 1, Kind: LogService, Title: "Замена масла", DoneDate: "2026-12-01", OdometerKm: int64Ptr(90000)},
		{ID: 2, Kind: LogService, Title: "Замена масла", DoneDate: "2026-06-01", OdometerKm: int64Ptr(95000)},
		{ID: 3, Kind: LogRepair, Title: "Замена тормозных колодок", DoneDate: "2026-03-01", OdometerKm: int64Ptr(79000)},
	}
	flags := EstimateDuplicateWork(estimate, logs, "2026-12-28", 96000)
	if len(flags) != 1 || flags[0].Code != "duplicate_recent_work" || flags[0].Line != 1 || flags[0].Severity != "high" {
		t.Fatalf("flags = %+v", flags)
	}
	if flags[0].DaysAgo != 27 || flags[0].KmSince == nil || *flags[0].KmSince != 6000 {
		t.Fatalf("window details = %+v", flags[0])
	}
	// Old date and far mileage must not match.
	if old := EstimateDuplicateWork(estimate, []ServiceLog{{ID: 4, Kind: LogService, Title: "Замена масла", DoneDate: "2026-06-01", OdometerKm: int64Ptr(80000)}}, "2026-12-28", 96000); len(old) != 0 {
		t.Fatalf("outside window matched: %+v", old)
	}
	// Either recent date or low mileage is enough.
	if byKm := EstimateDuplicateWork(estimate, []ServiceLog{{ID: 5, Kind: LogService, Title: "Замена масла", DoneDate: "2025-01-01", OdometerKm: int64Ptr(85000)}}, "2026-12-28", 96000); len(byKm) != 1 || byKm[0].Severity != "medium" {
		t.Fatalf("km window = %+v", byKm)
	}
	if byDate := EstimateDuplicateWork(estimate, []ServiceLog{{ID: 6, Kind: LogService, Title: "Замена масла", DoneDate: "2026-07-01", OdometerKm: int64Ptr(1000)}}, "2026-12-28", 96000); len(byDate) != 1 {
		t.Fatalf("date window = %+v", byDate)
	}
	if future := EstimateDuplicateWork(estimate, []ServiceLog{{ID: 7, Kind: LogService, Title: "Замена масла", DoneDate: "2027-01-01", OdometerKm: int64Ptr(95000)}}, "2026-12-28", 96000); len(future) != 0 {
		t.Fatalf("future log matched: %+v", future)
	}
	if document := EstimateDuplicateWork(estimate, []ServiceLog{{ID: 9, Kind: LogDocument, Title: "Замена масла", DoneDate: "2026-12-20", OdometerKm: int64Ptr(95000)}}, "2026-12-28", 96000); len(document) != 0 {
		t.Fatalf("document log matched: %+v", document)
	}
	if unrelated := EstimateDuplicateWork(estimate, []ServiceLog{{ID: 8, Kind: LogService, Title: "Шиномонтаж", DoneDate: "2026-12-20"}}, "2026-12-28", 96000); len(unrelated) != 0 {
		t.Fatalf("unrelated log matched: %+v", unrelated)
	}
}

func TestHandoffLinesDigestTracksStageAndValues(t *testing.T) {
	t.Parallel()
	lines := []HandoffLine{{LineID: "line-1", Kind: HandoffLineLabor, Title: "Work", AmountKopecks: 200}}
	repriced := []HandoffLine{{LineID: "line-1", Kind: HandoffLineLabor, Title: "Work", AmountKopecks: 900}}
	if EstimateLinesDigest(lines) == EstimateLinesDigest(repriced) || InvoiceLinesDigest(lines) == InvoiceLinesDigest(repriced) {
		t.Fatal("line digest did not change with amount")
	}
	if EstimateLinesDigest(lines) == InvoiceLinesDigest(lines) {
		t.Fatal("estimate and invoice digests must differ")
	}
}

func TestEstimateDuplicateWorkMatchesMultiLineHandoffHistory(t *testing.T) {
	t.Parallel()
	estimate := ParseEstimate("Замена масла 8500\nЗамена салонного фильтра 12000")
	logs := []ServiceLog{{
		ID: 1, Kind: LogRepair, Title: "Замена масла; Замена салонного фильтра", DoneDate: "2026-12-20",
	}}
	flags := EstimateDuplicateWork(estimate, logs, "2026-12-28", 0)
	if len(flags) != 2 || flags[0].Line != 1 || flags[1].Line != 2 {
		t.Fatalf("multi-line handoff history flags = %+v", flags)
	}
	if flags[0].Message == "" || !strings.Contains(flags[0].Message, "Замена масла") ||
		!strings.Contains(flags[1].Message, "Замена салонного фильтра") {
		t.Fatalf("flags should name the matched operation: %+v", flags)
	}
}

func TestEstimateDuplicateWorkPreservesDiagnosisIntent(t *testing.T) {
	t.Parallel()
	estimate := ParseEstimate("Ремонт подвески 12000")
	diagnosis := []ServiceLog{{ID: 1, Kind: LogRepair, Title: "Диагностика подвески", DoneDate: "2026-12-20"}}
	if flags := EstimateDuplicateWork(estimate, diagnosis, "2026-12-28", 0); len(flags) != 0 {
		t.Fatalf("diagnosis falsely matched repair: %+v", flags)
	}
	repair := []ServiceLog{{ID: 2, Kind: LogRepair, Title: "Ремонт подвески", DoneDate: "2026-12-20"}}
	if flags := EstimateDuplicateWork(estimate, repair, "2026-12-28", 0); len(flags) != 1 {
		t.Fatalf("repair history did not match repair estimate: %+v", flags)
	}
}

func int64Ptr(v int64) *int64 { return &v }
