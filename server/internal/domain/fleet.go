package domain

import (
	"encoding/csv"
	"fmt"
	"io"
	"math/big"
	"slices"
	"sort"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	FleetMinCars              = 3
	FleetInsuranceDueSoonDays = 30
	MaxFleetCompanyNameRunes  = 200
	MaxFleetTaxIDRunes        = 64
)

type FleetComplianceStatus string

const (
	FleetComplianceOK      FleetComplianceStatus = "ok"
	FleetComplianceDueSoon FleetComplianceStatus = "due_soon"
	FleetComplianceOverdue FleetComplianceStatus = "overdue"
)

func (s FleetComplianceStatus) rank() int {
	switch s {
	case FleetComplianceOverdue:
		return 2
	case FleetComplianceDueSoon:
		return 1
	default:
		return 0
	}
}

func worstFleetCompliance(statuses ...FleetComplianceStatus) FleetComplianceStatus {
	worst := FleetComplianceOK
	for _, status := range statuses {
		if status.rank() > worst.rank() {
			worst = status
		}
	}
	return worst
}

type FleetProfile struct {
	Enabled      bool   `json:"enabled"`
	BaseCurrency string `json:"baseCurrency"`
	CompanyName  string `json:"companyName"`
	TaxID        string `json:"taxId"`
	UpdatedAt    string `json:"updatedAt,omitempty"`
}

type FleetProfileInput struct {
	Enabled      bool   `json:"enabled"`
	BaseCurrency string `json:"baseCurrency"`
	CompanyName  string `json:"companyName"`
	TaxID        string `json:"taxId"`
}

func (in *FleetProfileInput) Normalize() error {
	in.CompanyName = strings.TrimSpace(in.CompanyName)
	in.TaxID = strings.TrimSpace(in.TaxID)
	in.BaseCurrency = strings.ToUpper(strings.TrimSpace(in.BaseCurrency))
	if in.BaseCurrency == "" {
		in.BaseCurrency = "RUB"
	}
	if !SupportedCurrency(in.BaseCurrency) {
		return &ValidationError{"baseCurrency", "Выберите поддерживаемую валюту."}
	}
	for _, field := range []struct {
		name  string
		value string
		max   int
	}{
		{"companyName", in.CompanyName, MaxFleetCompanyNameRunes},
		{"taxId", in.TaxID, MaxFleetTaxIDRunes},
	} {
		if utf8.RuneCountInString(field.value) > field.max {
			return &ValidationError{field.name, fmt.Sprintf("Максимальная длина — %d символов.", field.max)}
		}
		if strings.ContainsFunc(field.value, func(r rune) bool {
			return unicode.IsControl(r) || r == '\u2028' || r == '\u2029'
		}) {
			return &ValidationError{field.name, "Введите текст в одну строку без управляющих символов."}
		}
	}
	return nil
}

type FleetComplianceItem struct {
	ID            string                `json:"id"`
	Title         string                `json:"title"`
	DueDate       *string               `json:"dueDate,omitempty"`
	DueOdometerKm *int64                `json:"dueOdometerKm,omitempty"`
	DaysRemaining *int64                `json:"daysRemaining,omitempty"`
	KmRemaining   *int64                `json:"kmRemaining,omitempty"`
	Status        FleetComplianceStatus `json:"status"`
}

type FleetComplianceGroup struct {
	Status  FleetComplianceStatus `json:"status"`
	Overdue int                   `json:"overdue"`
	DueSoon int                   `json:"dueSoon"`
	OK      int                   `json:"ok"`
	Items   []FleetComplianceItem `json:"items"`
}

type FleetComplianceRow struct {
	CarID       CarID                 `json:"carId"`
	CarName     string                `json:"carName"`
	Currency    string                `json:"currency"`
	AccessRole  AccessRole            `json:"accessRole"`
	Overall     FleetComplianceStatus `json:"overall"`
	Maintenance FleetComplianceGroup  `json:"maintenance"`
	Insurance   FleetComplianceGroup  `json:"insurance"`
	Documents   FleetComplianceGroup  `json:"documents"`
}

type FleetCurrencySummary struct {
	Currency         string            `json:"currency"`
	CarCount         int               `json:"carCount"`
	TotalKopecks     *big.Int          `json:"totalKopecks"`
	DistanceKm       int64             `json:"distanceKm"`
	CostPerKmKopecks *big.Int          `json:"costPerKmKopecks"`
	ByCategory       []CategorySummary `json:"byCategory"`
}

type FleetOverview struct {
	AsOf              string                 `json:"asOf"`
	FleetModeEligible bool                   `json:"fleetModeEligible"`
	ActiveCarCount    int                    `json:"activeCarCount"`
	Profile           FleetProfile           `json:"profile"`
	Matrix            []FleetComplianceRow   `json:"matrix"`
	Currencies        []FleetCurrencySummary `json:"currencies"`
}

type FleetExpenseAmount struct {
	Category Category
	Amount   Kopecks // Refunds are negative.
}

type FleetCarSnapshot struct {
	ID          CarID
	Name        string
	Currency    string
	AccessRole  AccessRole
	OdometerKm  int64
	DistanceKm  int64
	Maintenance []MaintenanceItem
	Insurance   []InsurancePolicy
	Expenses    []FleetExpenseAmount
}

type FleetOverviewInput struct {
	AsOf    string
	Profile FleetProfile
	Cars    []FleetCarSnapshot
}

type fleetCurrencyAccumulator struct {
	summary    FleetCurrencySummary
	total      *big.Int
	byCategory map[Category]*big.Int
	counts     map[Category]int64
}

func BuildFleetOverview(in FleetOverviewInput) FleetOverview {
	asOf := in.AsOf
	if asOf == "" {
		asOf = Today()
	}
	profile := in.Profile
	profile.BaseCurrency = LedgerCurrency(profile.BaseCurrency)
	overview := FleetOverview{
		AsOf:           asOf,
		ActiveCarCount: len(in.Cars),
		Profile:        profile,
		Matrix:         make([]FleetComplianceRow, 0, len(in.Cars)),
		Currencies:     make([]FleetCurrencySummary, 0),
	}
	overview.FleetModeEligible = len(in.Cars) >= FleetMinCars || profile.Enabled

	accumulators := make(map[string]*fleetCurrencyAccumulator)
	for _, car := range in.Cars {
		currency := LedgerCurrency(car.Currency)
		row := buildFleetComplianceRow(car, currency, asOf)
		overview.Matrix = append(overview.Matrix, row)

		acc := accumulators[currency]
		if acc == nil {
			acc = &fleetCurrencyAccumulator{
				summary:    FleetCurrencySummary{Currency: currency, ByCategory: make([]CategorySummary, 0)},
				total:      new(big.Int),
				byCategory: make(map[Category]*big.Int),
				counts:     make(map[Category]int64),
			}
			accumulators[currency] = acc
		}
		acc.summary.CarCount++
		if car.DistanceKm > 0 {
			acc.summary.DistanceKm += car.DistanceKm
		}
		for _, expense := range car.Expenses {
			amount := big.NewInt(int64(expense.Amount))
			acc.total.Add(acc.total, amount)
			bucket := acc.byCategory[expense.Category]
			if bucket == nil {
				bucket = new(big.Int)
				acc.byCategory[expense.Category] = bucket
			}
			bucket.Add(bucket, amount)
			acc.counts[expense.Category]++
		}
	}

	for _, acc := range accumulators {
		total := new(big.Int).Set(acc.total)
		acc.summary.TotalKopecks = total
		acc.summary.CostPerKmKopecks = PerKmRateKopecks(total, acc.summary.DistanceKm)
		acc.summary.ByCategory = make([]CategorySummary, 0, len(acc.byCategory))
		for category, amount := range acc.byCategory {
			acc.summary.ByCategory = append(acc.summary.ByCategory, CategorySummary{
				Category:     category,
				TotalKopecks: new(big.Int).Set(amount),
				Count:        acc.counts[category],
				SharePercent: SharePercent(amount, total),
			})
		}
		sort.Slice(acc.summary.ByCategory, func(i, j int) bool {
			a, b := acc.summary.ByCategory[i], acc.summary.ByCategory[j]
			if cmp := a.TotalKopecks.Cmp(b.TotalKopecks); cmp != 0 {
				return cmp > 0
			}
			return a.Category < b.Category
		})
		overview.Currencies = append(overview.Currencies, acc.summary)
	}
	slices.SortFunc(overview.Currencies, func(a, b FleetCurrencySummary) int {
		return strings.Compare(a.Currency, b.Currency)
	})
	return overview
}

func buildFleetComplianceRow(car FleetCarSnapshot, currency, asOf string) FleetComplianceRow {
	maintenance := make([]FleetComplianceItem, 0)
	documents := make([]FleetComplianceItem, 0)
	for _, item := range car.Maintenance {
		evaluated := EvaluateMaintenance(item, car.OdometerKm, asOf)
		entry := FleetComplianceItem{
			ID:            fmt.Sprintf("maintenance:%d", item.ID),
			Title:         evaluated.Title,
			DueDate:       evaluated.DueDate,
			DueOdometerKm: evaluated.DueOdometerKm,
			DaysRemaining: evaluated.DaysRemaining,
			KmRemaining:   evaluated.KmRemaining,
			Status:        fleetMaintenanceStatus(evaluated.Status),
		}
		if item.Kind == MaintenanceDocument {
			entry.ID = fmt.Sprintf("document:%d", item.ID)
			documents = append(documents, entry)
		} else {
			maintenance = append(maintenance, entry)
		}
	}

	insurance := make([]FleetComplianceItem, 0)
	for _, selection := range selectFleetInsuranceCoverage(car.Insurance, asOf) {
		policy := selection.policy
		title := policy.Company
		if label := policy.Kind.LabelRU(); label != "" {
			title = label + " · " + policy.Company
		}
		dueDate := selection.dueDate
		days := selection.daysRemaining
		insurance = append(insurance, FleetComplianceItem{
			ID:            fmt.Sprintf("insurance:%d", policy.ID),
			Title:         title,
			DueDate:       &dueDate,
			DaysRemaining: &days,
			Status:        selection.status,
		})
	}

	maintenanceGroup := newFleetComplianceGroup(maintenance)
	insuranceGroup := newFleetComplianceGroup(insurance)
	documentsGroup := newFleetComplianceGroup(documents)
	return FleetComplianceRow{
		CarID:       car.ID,
		CarName:     car.Name,
		Currency:    currency,
		AccessRole:  car.AccessRole,
		Overall:     worstFleetCompliance(maintenanceGroup.Status, insuranceGroup.Status, documentsGroup.Status),
		Maintenance: maintenanceGroup,
		Insurance:   insuranceGroup,
		Documents:   documentsGroup,
	}
}

type fleetInsuranceSelection struct {
	policy        InsurancePolicy
	dueDate       string
	daysRemaining int64
	status        FleetComplianceStatus
}

func selectFleetInsuranceCoverage(policies []InsurancePolicy, asOf string) []fleetInsuranceSelection {
	byKind := make(map[InsurancePolicyKind][]InsurancePolicy)
	for _, policy := range policies {
		byKind[policy.Kind] = append(byKind[policy.Kind], policy)
	}
	selections := make([]fleetInsuranceSelection, 0, len(byKind))
	for _, kindPolicies := range byKind {
		var active, expired, future *InsurancePolicy
		for i := range kindPolicies {
			policy := &kindPolicies[i]
			switch {
			case policy.StartDate <= asOf && policy.EndDate >= asOf:
				if active == nil || policy.EndDate > active.EndDate || (policy.EndDate == active.EndDate && policy.ID > active.ID) {
					active = policy
				}
			case policy.EndDate < asOf:
				if expired == nil || policy.EndDate > expired.EndDate || (policy.EndDate == expired.EndDate && policy.ID > expired.ID) {
					expired = policy
				}
			default:
				if future == nil || policy.StartDate < future.StartDate ||
					(policy.StartDate == future.StartDate && policy.ID < future.ID) {
					future = policy
				}
			}
		}
		switch {
		case active != nil:
			days := CalendarDaysBetween(asOf, active.EndDate)
			status := FleetComplianceOK
			if days <= FleetInsuranceDueSoonDays {
				status = FleetComplianceDueSoon
			}
			selections = append(selections, fleetInsuranceSelection{
				policy: *active, dueDate: active.EndDate, daysRemaining: days, status: status,
			})
		case expired != nil:
			// A future renewal does not close a coverage gap today.
			selections = append(selections, fleetInsuranceSelection{
				policy: *expired, dueDate: expired.EndDate,
				daysRemaining: CalendarDaysBetween(asOf, expired.EndDate), status: FleetComplianceOverdue,
			})
		case future != nil:
			selections = append(selections, fleetInsuranceSelection{
				policy: *future, dueDate: future.StartDate,
				daysRemaining: CalendarDaysBetween(asOf, future.StartDate), status: FleetComplianceOverdue,
			})
		}
	}
	slices.SortFunc(selections, func(a, b fleetInsuranceSelection) int {
		if a.dueDate != b.dueDate {
			return strings.Compare(a.dueDate, b.dueDate)
		}
		return int(a.policy.ID - b.policy.ID)
	})
	return selections
}

func fleetMaintenanceStatus(status MaintenanceStatus) FleetComplianceStatus {
	switch status {
	case MaintenanceOverdue:
		return FleetComplianceOverdue
	case MaintenanceDueSoon:
		return FleetComplianceDueSoon
	default:
		return FleetComplianceOK
	}
}

func newFleetComplianceGroup(items []FleetComplianceItem) FleetComplianceGroup {
	group := FleetComplianceGroup{Status: FleetComplianceOK, Items: items}
	if group.Items == nil {
		group.Items = make([]FleetComplianceItem, 0)
	}
	for _, item := range items {
		switch item.Status {
		case FleetComplianceOverdue:
			group.Overdue++
		case FleetComplianceDueSoon:
			group.DueSoon++
		default:
			group.OK++
		}
		group.Status = worstFleetCompliance(group.Status, item.Status)
	}
	return group
}

type FleetExportRow struct {
	CarID                 CarID
	CarName               string
	Currency              string
	Date                  string
	DatePrecision         DatePrecision
	Category              Category
	Subcategory           string
	Amount                Kopecks
	LitersML              *int64
	OdometerKm            *int64
	Comment               string
	Source                EntrySource
	RefundOfExpenseID     *int64
	ExternalTransactionID *string
}

var fleetExpenseCSVHeader = []string{
	"car_id", "car_name", "date", "date_precision", "category", "subcategory",
	"amount", "currency", "liters", "odometer_km", "comment", "source",
	"is_refund", "refund_of_expense_id", "external_transaction_id",
}

// EscapeCSVFormula prevents spreadsheet formula execution while keeping the cell text intact.
func EscapeCSVFormula(value string) string {
	if value == "" {
		return value
	}
	if value[0] == '\t' || value[0] == '\r' {
		return "'" + value
	}
	for _, r := range value {
		if unicode.IsSpace(r) {
			continue
		}
		switch r {
		case '=', '+', '-', '@':
			return "'" + value
		}
		break
	}
	return value
}

func normalizeFleetCSVLineEndings(value string) string {
	if !strings.Contains(value, "\r") {
		return value
	}
	value = strings.ReplaceAll(value, "\r\n", "\n")
	return strings.ReplaceAll(value, "\r", "\n")
}

func escapeFleetCSVRow(cells []string) []string {
	escaped := make([]string, len(cells))
	for i, cell := range cells {
		escaped[i] = normalizeFleetCSVLineEndings(EscapeCSVFormula(cell))
	}
	return escaped
}

// WriteFleetExpenseCSV writes an RFC 4180 expense ledger with formula-injection escaping.
func WriteFleetExpenseCSV(w io.Writer, rows []FleetExportRow) error {
	writer := csv.NewWriter(w)
	writer.UseCRLF = true
	if err := writer.Write(escapeFleetCSVRow(fleetExpenseCSVHeader)); err != nil {
		return err
	}
	for _, row := range rows {
		odometer := ""
		if row.OdometerKm != nil {
			odometer = strconv.FormatInt(*row.OdometerKm, 10)
		}
		refundOf := ""
		if row.RefundOfExpenseID != nil {
			refundOf = strconv.FormatInt(*row.RefundOfExpenseID, 10)
		}
		external := ""
		if row.ExternalTransactionID != nil {
			external = *row.ExternalTransactionID
		}
		cells := escapeFleetCSVRow([]string{
			strconv.FormatInt(int64(row.CarID), 10),
			row.CarName,
			row.Date,
			string(row.DatePrecision),
			string(row.Category),
			row.Subcategory,
			FormatRublesCSV(row.Amount),
			LedgerCurrency(row.Currency),
			FormatLitersCSV(row.LitersML),
			odometer,
			row.Comment,
			string(row.Source),
			strconv.FormatBool(row.RefundOfExpenseID != nil),
			refundOf,
			external,
		})
		if err := writer.Write(cells); err != nil {
			return err
		}
	}
	writer.Flush()
	return writer.Error()
}
