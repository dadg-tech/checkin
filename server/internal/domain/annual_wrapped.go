package domain

import (
	"math"
	"sort"
	"strings"
)

// AnnualWrappedExpense is one posted expense considered by the annual report.
// FuelBrand and FuelStation are already extracted from structured fields; private
// comments never enter the aggregator.
type AnnualWrappedExpense struct {
	ID            int64
	Date          string
	Category      Category
	AmountKopecks Kopecks
	Refund        bool
	LitersML      *int64
	FuelBrand     string
	FuelStation   string
}

type AnnualWrappedReading struct {
	ID         int64
	Date       string
	OdometerKm int64
}

type AnnualWrappedServiceLog struct {
	ID            int64
	Date          string
	Kind          ServiceLogKind
	Title         string
	AmountKopecks *Kopecks
}

type AnnualWrappedInput struct {
	Year        int
	Currency    string
	Expenses    []AnnualWrappedExpense
	Readings    []AnnualWrappedReading
	ServiceLogs []AnnualWrappedServiceLog
}

type AnnualWrappedOptions struct {
	// Shareable redacts free-form labels and the top fuel brand/station.
	Shareable bool
	// IncludeAmounts gates every monetary figure, including cost per km.
	IncludeAmounts bool
}

type AnnualWrappedCategory struct {
	Category     Category `json:"category"`
	TotalKopecks *Kopecks `json:"totalKopecks,omitempty"`
	Count        int64    `json:"count"`
	SharePercent int64    `json:"sharePercent"`
}

type AnnualWrappedRepair struct {
	SourceID      int64    `json:"sourceId,omitempty"`
	Title         string   `json:"title,omitempty"`
	AmountKopecks *Kopecks `json:"amountKopecks,omitempty"`
}

type AnnualWrappedWin struct {
	Category      Category `json:"category"`
	ChangePercent int64    `json:"changePercent"`
	SavedKopecks  *Kopecks `json:"savedKopecks,omitempty"`
}

type AnnualWrappedComparison struct {
	PreviousYear              int      `json:"previousYear"`
	Available                 bool     `json:"available"`
	DistanceKm                *int64   `json:"distanceKm,omitempty"`
	PreviousDistanceKm        *int64   `json:"previousDistanceKm,omitempty"`
	EntryCount                int64    `json:"entryCount"`
	PreviousEntryCount        int64    `json:"previousEntryCount"`
	FuelCount                 int64    `json:"fuelCount"`
	PreviousFuelCount         int64    `json:"previousFuelCount"`
	TotalLiters               float64  `json:"totalLiters"`
	PreviousTotalLiters       float64  `json:"previousTotalLiters"`
	ServiceVisitCount         int64    `json:"serviceVisitCount"`
	PreviousServiceVisitCount int64    `json:"previousServiceVisitCount"`
	TotalKopecks              *Kopecks `json:"totalKopecks,omitempty"`
	PreviousTotalKopecks      *Kopecks `json:"previousTotalKopecks,omitempty"`
	TotalChangePercent        *int64   `json:"totalChangePercent,omitempty"`
}

type AnnualWrappedReport struct {
	Year               int                      `json:"year"`
	Currency           string                   `json:"currency"`
	Shareable          bool                     `json:"shareable"`
	IncludeAmounts     bool                     `json:"includeAmounts"`
	DistanceKm         *int64                   `json:"distanceKm,omitempty"`
	EntryCount         int64                    `json:"entryCount"`
	FuelCount          int64                    `json:"fuelCount"`
	TotalLiters        float64                  `json:"totalLiters"`
	ServiceVisitCount  int64                    `json:"serviceVisitCount"`
	TopFuelBrand       string                   `json:"topFuelBrand,omitempty"`
	TopFuelStation     string                   `json:"topFuelStation,omitempty"`
	FuelBrandRedacted  bool                     `json:"fuelBrandRedacted,omitempty"`
	TopExpenseCategory *AnnualWrappedCategory   `json:"topExpenseCategory,omitempty"`
	TotalKopecks       *Kopecks                 `json:"totalKopecks,omitempty"`
	CostPerKmKopecks   *Kopecks                 `json:"costPerKmKopecks,omitempty"`
	Categories         []AnnualWrappedCategory  `json:"categories,omitempty"`
	BiggestRepair      *AnnualWrappedRepair     `json:"biggestRepair,omitempty"`
	BiggestWin         *AnnualWrappedWin        `json:"biggestWin,omitempty"`
	YearOverYear       *AnnualWrappedComparison `json:"yearOverYear,omitempty"`
}

type annualWrappedTotals struct {
	total         Kopecks
	entries       int64
	fuelCount     int64
	totalML       int64
	serviceVisits int64
	byCategory    map[Category]Kopecks
	categoryCount map[Category]int64
	brandCount    map[string]int64
	stationCount  map[string]int64
	hasData       bool
}

func newAnnualWrappedTotals() annualWrappedTotals {
	return annualWrappedTotals{
		byCategory:    map[Category]Kopecks{},
		categoryCount: map[Category]int64{},
		brandCount:    map[string]int64{},
		stationCount:  map[string]int64{},
	}
}

func (t *annualWrappedTotals) addExpense(e AnnualWrappedExpense) {
	if e.Refund {
		t.total -= e.AmountKopecks
		t.byCategory[e.Category] -= e.AmountKopecks
		if e.Category == Fuel && e.LitersML != nil {
			t.totalML -= *e.LitersML
		}
		return
	}
	t.hasData = true
	t.entries++
	t.total += e.AmountKopecks
	t.byCategory[e.Category] += e.AmountKopecks
	t.categoryCount[e.Category]++
	if e.Category == Fuel {
		t.fuelCount++
		if e.LitersML != nil {
			t.totalML += *e.LitersML
		}
		if brand := strings.TrimSpace(e.FuelBrand); brand != "" {
			t.brandCount[brand]++
		}
		if station := strings.TrimSpace(e.FuelStation); station != "" {
			t.stationCount[station]++
		}
	}
}

func (t *annualWrappedTotals) addServiceLog(l AnnualWrappedServiceLog) {
	if l.Kind != LogService && l.Kind != LogRepair {
		return
	}
	t.hasData = true
	t.serviceVisits++
}

func (t annualWrappedTotals) liters() float64 {
	return math.Round(float64(t.totalML)/100.0) / 10.0
}

func yearOf(date string) int {
	if len(date) < 4 {
		return 0
	}
	year := 0
	for _, r := range date[:4] {
		if r < '0' || r > '9' {
			return 0
		}
		year = year*10 + int(r-'0')
	}
	return year
}

func topLabel(counts map[string]int64) string {
	best := ""
	var bestCount int64
	for label, count := range counts {
		if count > bestCount || (count == bestCount && (best == "" || label < best)) {
			best, bestCount = label, count
		}
	}
	return best
}

func distanceForYear(readings []AnnualWrappedReading, year int) *int64 {
	var minimum, maximum int64
	found := false
	var baseline *AnnualWrappedReading
	for i := range readings {
		r := readings[i]
		if r.OdometerKm <= 0 {
			continue
		}
		readingYear := yearOf(r.Date)
		if readingYear == year {
			if !found {
				minimum, maximum, found = r.OdometerKm, r.OdometerKm, true
			} else {
				if r.OdometerKm < minimum {
					minimum = r.OdometerKm
				}
				if r.OdometerKm > maximum {
					maximum = r.OdometerKm
				}
			}
			continue
		}
		if readingYear > 0 && readingYear < year {
			if baseline == nil || r.Date > baseline.Date || (r.Date == baseline.Date && r.ID > baseline.ID) {
				candidate := r
				baseline = &candidate
			}
		}
	}
	if !found {
		return nil
	}
	start := minimum
	// A reading on or before December 31 of year-1 is the true year-start
	// baseline. Without it, only in-year readings can bound the distance.
	if baseline != nil && baseline.OdometerKm <= maximum {
		start = baseline.OdometerKm
	}
	if maximum <= start {
		return nil
	}
	distance := maximum - start
	return &distance
}

func roundDiv(numerator, denominator int64) int64 {
	if denominator == 0 {
		return 0
	}
	if numerator >= 0 {
		return (numerator + denominator/2) / denominator
	}
	return -((-numerator + denominator/2) / denominator)
}

func percentChange(current, previous int64) *int64 {
	if previous == 0 {
		return nil
	}
	change := roundDiv((current-previous)*100, previous)
	return &change
}

func sortedCategories(totals annualWrappedTotals) []Category {
	categories := make([]Category, 0, len(totals.byCategory))
	for category, amount := range totals.byCategory {
		if amount > 0 {
			categories = append(categories, category)
		}
	}
	sort.Slice(categories, func(i, j int) bool {
		left, right := totals.byCategory[categories[i]], totals.byCategory[categories[j]]
		if left != right {
			return left > right
		}
		return categories[i] < categories[j]
	})
	return categories
}

func categoryViews(totals annualWrappedTotals, includeAmounts bool) []AnnualWrappedCategory {
	categories := sortedCategories(totals)
	views := make([]AnnualWrappedCategory, 0, len(categories))
	for _, category := range categories {
		amount := totals.byCategory[category]
		view := AnnualWrappedCategory{
			Category:     category,
			Count:        totals.categoryCount[category],
			SharePercent: roundDiv(int64(amount)*100, int64(totals.total)),
		}
		if includeAmounts {
			value := amount
			view.TotalKopecks = &value
		}
		views = append(views, view)
	}
	return views
}

func repairHighlight(year int, serviceLogs []AnnualWrappedServiceLog, expenses []AnnualWrappedExpense, shareable bool) *AnnualWrappedRepair {
	var best *AnnualWrappedRepair
	var bestAmount Kopecks
	for _, log := range serviceLogs {
		if yearOf(log.Date) != year || (log.Kind != LogService && log.Kind != LogRepair) || log.AmountKopecks == nil || *log.AmountKopecks <= 0 {
			continue
		}
		if best == nil || *log.AmountKopecks > bestAmount || (*log.AmountKopecks == bestAmount && log.ID < best.SourceID) {
			amount := *log.AmountKopecks
			bestAmount = amount
			best = &AnnualWrappedRepair{SourceID: log.ID, AmountKopecks: &amount}
			if !shareable {
				best.Title = strings.TrimSpace(log.Title)
			}
		}
	}
	if best != nil {
		return best
	}
	for _, expense := range expenses {
		if yearOf(expense.Date) != year || expense.Refund || expense.Category != Service || expense.AmountKopecks <= 0 {
			continue
		}
		if best == nil || expense.AmountKopecks > bestAmount || (expense.AmountKopecks == bestAmount && expense.ID < best.SourceID) {
			amount := expense.AmountKopecks
			bestAmount = amount
			best = &AnnualWrappedRepair{SourceID: expense.ID, AmountKopecks: &amount}
		}
	}
	return best
}

// BuildAnnualWrapped aggregates one calendar year without touching storage.
// It is deterministic for identical input and never emits free-form user notes.
func BuildAnnualWrapped(input AnnualWrappedInput, options AnnualWrappedOptions) AnnualWrappedReport {
	year := input.Year
	current := newAnnualWrappedTotals()
	previous := newAnnualWrappedTotals()
	for _, expense := range input.Expenses {
		switch yearOf(expense.Date) {
		case year:
			current.addExpense(expense)
		case year - 1:
			previous.addExpense(expense)
		}
	}
	for _, log := range input.ServiceLogs {
		switch yearOf(log.Date) {
		case year:
			current.addServiceLog(log)
		case year - 1:
			previous.addServiceLog(log)
		}
	}
	for _, reading := range input.Readings {
		switch yearOf(reading.Date) {
		case year:
			current.hasData = true
		case year - 1:
			previous.hasData = true
		}
	}

	report := AnnualWrappedReport{
		Year:              year,
		Currency:          input.Currency,
		Shareable:         options.Shareable,
		IncludeAmounts:    options.IncludeAmounts,
		DistanceKm:        distanceForYear(input.Readings, year),
		EntryCount:        current.entries,
		FuelCount:         current.fuelCount,
		TotalLiters:       current.liters(),
		ServiceVisitCount: current.serviceVisits,
	}
	report.Categories = categoryViews(current, options.IncludeAmounts)
	if len(report.Categories) > 0 {
		top := report.Categories[0]
		report.TopExpenseCategory = &top
	}
	if options.IncludeAmounts {
		total := current.total
		report.TotalKopecks = &total
		if report.DistanceKm != nil && *report.DistanceKm > 0 {
			perKm := Kopecks(roundDiv(int64(total), *report.DistanceKm))
			report.CostPerKmKopecks = &perKm
		}
	}

	if current.fuelCount > 0 {
		if options.Shareable {
			report.FuelBrandRedacted = true
		} else {
			report.TopFuelBrand = topLabel(current.brandCount)
			report.TopFuelStation = topLabel(current.stationCount)
		}
	}
	report.BiggestRepair = repairHighlight(year, input.ServiceLogs, input.Expenses, options.Shareable)

	// Biggest win is the category with the largest year-over-year decrease.
	var winCategory Category
	var winSaved Kopecks
	var winPercent int64
	foundWin := false
	for category, previousAmount := range previous.byCategory {
		currentAmount := current.byCategory[category]
		if previousAmount <= currentAmount || previousAmount <= 0 {
			continue
		}
		saved := previousAmount - currentAmount
		percent := roundDiv(int64(saved)*100, int64(previousAmount))
		if !foundWin || saved > winSaved || (saved == winSaved && category < winCategory) {
			winCategory, winSaved, winPercent, foundWin = category, saved, percent, true
		}
	}
	if foundWin {
		win := &AnnualWrappedWin{Category: winCategory, ChangePercent: winPercent}
		if options.IncludeAmounts {
			saved := winSaved
			win.SavedKopecks = &saved
		}
		report.BiggestWin = win
	}

	previousDistance := distanceForYear(input.Readings, year-1)
	comparison := &AnnualWrappedComparison{
		PreviousYear:              year - 1,
		Available:                 previous.hasData,
		DistanceKm:                report.DistanceKm,
		PreviousDistanceKm:        previousDistance,
		EntryCount:                current.entries,
		PreviousEntryCount:        previous.entries,
		FuelCount:                 current.fuelCount,
		PreviousFuelCount:         previous.fuelCount,
		TotalLiters:               current.liters(),
		PreviousTotalLiters:       previous.liters(),
		ServiceVisitCount:         current.serviceVisits,
		PreviousServiceVisitCount: previous.serviceVisits,
	}
	if options.IncludeAmounts {
		total, previousTotal := current.total, previous.total
		comparison.TotalKopecks = &total
		comparison.PreviousTotalKopecks = &previousTotal
		comparison.TotalChangePercent = percentChange(int64(total), int64(previousTotal))
	}
	report.YearOverYear = comparison

	if options.Shareable {
		report = SanitizeAnnualWrappedForShare(report)
	}
	return report
}

// SanitizeAnnualWrappedForShare enforces the public card privacy contract even
// when a stored snapshot was generated by an older release. Monetary fields
// stay gated by IncludeAmounts; labels, station/brand and titles are stripped.
func SanitizeAnnualWrappedForShare(report AnnualWrappedReport) AnnualWrappedReport {
	report.Shareable = true
	if report.TopFuelBrand != "" || report.TopFuelStation != "" || report.FuelCount > 0 {
		report.FuelBrandRedacted = true
	}
	report.TopFuelBrand = ""
	report.TopFuelStation = ""
	if report.TopExpenseCategory != nil {
		cleaned := *report.TopExpenseCategory
		if !report.IncludeAmounts {
			cleaned.TotalKopecks = nil
		}
		report.TopExpenseCategory = &cleaned
	}
	for i := range report.Categories {
		if !report.IncludeAmounts {
			report.Categories[i].TotalKopecks = nil
		}
	}
	if !report.IncludeAmounts {
		report.TotalKopecks = nil
		report.CostPerKmKopecks = nil
	}
	if report.BiggestRepair != nil {
		cleaned := *report.BiggestRepair
		cleaned.Title = ""
		if !report.IncludeAmounts {
			cleaned.AmountKopecks = nil
		}
		report.BiggestRepair = &cleaned
	}
	if report.BiggestWin != nil && !report.IncludeAmounts {
		cleaned := *report.BiggestWin
		cleaned.SavedKopecks = nil
		report.BiggestWin = &cleaned
	}
	if report.YearOverYear != nil {
		cleaned := *report.YearOverYear
		if !report.IncludeAmounts {
			cleaned.TotalKopecks = nil
			cleaned.PreviousTotalKopecks = nil
			cleaned.TotalChangePercent = nil
		}
		report.YearOverYear = &cleaned
	}
	return report
}
