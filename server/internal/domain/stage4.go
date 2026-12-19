package domain

import (
	"fmt"
	"math"
	"math/big"
	"strconv"
	"strings"
	"time"
	"unicode"
)

const MaxAttachmentBytes = 10 << 20 // 10 MB

type Attachment struct {
	ID           int64  `json:"id"`
	ExpenseID    *int64 `json:"expenseId"`
	ServiceLogID *int64 `json:"serviceLogId"`
	FilePath     string `json:"-"`
	OriginalName string `json:"originalName"`
	ContentType  string `json:"contentType"`
	SizeBytes    int64  `json:"sizeBytes"`
	CreatedAt    string `json:"createdAt"`
	FileDigest   []byte `json:"-"`
}

type SearchScope string

const (
	SearchAll         SearchScope = "all"
	SearchExpenses    SearchScope = "expenses"
	SearchServiceLogs SearchScope = "service_logs"
)

type SearchFilter struct {
	Query    string
	Category *Category
	From     string
	To       string
	Scope    SearchScope
	Limit    int
}

type SearchResult struct {
	Query               string       `json:"query"`
	Expenses            []Expense    `json:"expenses"`
	ServiceLogs         []ServiceLog `json:"serviceLogs"`
	TotalExpenseKopecks *big.Int     `json:"totalExpenseKopecks"`
}

const MonthlyExpenseMonths = 12

type MonthlyExpensePoint struct {
	Month        string   `json:"month"`
	TotalKopecks *big.Int `json:"totalKopecks"`
	EntryCount   int64    `json:"entryCount"`
}

type PeriodTotals struct {
	From         string   `json:"from"`
	To           string   `json:"to"`
	TotalKopecks *big.Int `json:"totalKopecks"`
	EntryCount   int64    `json:"entryCount"`
	FuelCount    int64    `json:"fuelCount"`
	TotalLiters  float64  `json:"totalLiters"`
}

type CategoryComparison struct {
	Category        Category `json:"category"`
	CurrentKopecks  *big.Int `json:"currentKopecks"`
	PreviousKopecks *big.Int `json:"previousKopecks"`
	DeltaKopecks    *big.Int `json:"deltaKopecks"`
	DeltaPercent    *int64   `json:"deltaPercent"`
	CurrentCount    int64    `json:"currentCount"`
	PreviousCount   int64    `json:"previousCount"`
}

type CompareResult struct {
	Current        PeriodTotals         `json:"current"`
	Previous       PeriodTotals         `json:"previous"`
	DeltaKopecks   *big.Int             `json:"deltaKopecks"`
	DeltaPercent   *int64               `json:"deltaPercent"`
	CategoryFilter *Category            `json:"categoryFilter"`
	ByCategory     []CategoryComparison `json:"byCategory"`
}

type CSVImportRowError struct {
	Field   string `json:"field,omitempty"`
	Row     int    `json:"row"`
	Message string `json:"message"`
}

type CSVImportResult struct {
	Imported int `json:"imported"`
	Skipped  int `json:"skipped"`
}

type TelegramChatMode string

const (
	ChatModeIdle            TelegramChatMode = "idle"
	ChatModeClarifyExpense  TelegramChatMode = "clarify_expense"
	ChatModePendingPhoto    TelegramChatMode = "pending_photo"
	ChatModeConfirmTemplate TelegramChatMode = "confirm_template"
)

type TelegramChatState struct {
	ChatID             int64
	UserID             UserID
	ActiveCarID        CarID
	MenuConfiguredAt   *string
	Mode               TelegramChatMode
	DraftJSON          string
	PendingFilePath    *string
	PendingFileName    *string
	PendingContentType *string
	PendingSizeBytes   *int64
	LastExpenseID      *int64
	LastAttachmentID   *int64
	LastIntakeBatchID  *int64
	UpdatedAt          string
}

func (s TelegramChatState) WithoutDraft() TelegramChatState {
	s.Mode, s.DraftJSON = ChatModeIdle, "{}"
	s.PendingFilePath, s.PendingFileName, s.PendingContentType, s.PendingSizeBytes = nil, nil, nil, nil
	return s
}

func ValidAttachmentContentType(contentType string) bool {
	switch contentType {
	case "image/jpeg", "image/png", "image/webp", "application/pdf":
		return true
	}
	return false
}

func CategoryLabelRU(c Category) string {
	switch c {
	case Fuel:
		return "Топливо"
	case Service:
		return "Сервис"
	case Wash:
		return "Мойка"
	case Parking:
		return "Парковка"
	case Insurance:
		return "Страховка"
	case TireExpense:
		return "Шины"
	case Other:
		return "Другое"
	default:
		return string(c)
	}
}

func ServiceLogKindLabelRU(k ServiceLogKind) string {
	switch k {
	case LogService:
		return "ТО"
	case LogRepair:
		return "Ремонт"
	case LogDocument:
		return "Документы"
	default:
		return string(k)
	}
}

const RublesPattern = `((?:\d{1,3}(?:\p{Zs}\d{3})+|\d+)(?:[.,]\d{1,2})?)`

// ParseRublesToKopecks parses a decimal ruble amount strictly into integer kopecks without floats.
func ParseRublesToKopecks(raw string) (Kopecks, error) {
	cleaned := strings.TrimSpace(raw)
	cleaned = strings.TrimSuffix(cleaned, "₽")
	cleaned = strings.TrimSpace(cleaned)
	var b strings.Builder
	for _, r := range cleaned {
		if unicode.IsSpace(r) || r == '\u00A0' || r == '_' {
			continue
		}
		if r == ',' {
			b.WriteByte('.')
			continue
		}
		b.WriteRune(r)
	}
	normalized := b.String()
	if normalized == "" {
		return 0, &ValidationError{"amount", "Укажите сумму больше нуля."}
	}
	if strings.HasPrefix(normalized, "-") || strings.HasPrefix(normalized, "+") {
		return 0, &ValidationError{"amount", "Сумма должна быть положительным числом."}
	}
	parts := strings.Split(normalized, ".")
	if len(parts) > 2 {
		return 0, &ValidationError{"amount", "Некорректный формат суммы."}
	}
	wholeStr := parts[0]
	fracStr := ""
	if len(parts) == 2 {
		fracStr = parts[1]
	}
	if wholeStr == "" && fracStr == "" {
		return 0, &ValidationError{"amount", "Укажите сумму больше нуля."}
	}
	if wholeStr == "" {
		wholeStr = "0"
	}
	if len(fracStr) > 2 {
		return 0, &ValidationError{"amount", "Сумма может содержать не более двух знаков после запятой."}
	}
	for _, r := range wholeStr {
		if r < '0' || r > '9' {
			return 0, &ValidationError{"amount", "Некорректный формат суммы."}
		}
	}
	for _, r := range fracStr {
		if r < '0' || r > '9' {
			return 0, &ValidationError{"amount", "Некорректный формат суммы."}
		}
	}
	for len(fracStr) < 2 {
		fracStr += "0"
	}
	whole, err := strconv.ParseInt(wholeStr, 10, 64)
	if err != nil || whole > (math.MaxInt64-99)/100 {
		return 0, &ValidationError{"amount", "Сумма слишком большая."}
	}
	frac, err := strconv.ParseInt(fracStr, 10, 64)
	if err != nil {
		return 0, &ValidationError{"amount", "Некорректный формат суммы."}
	}
	total := whole*100 + frac
	if total <= 0 {
		return 0, &ValidationError{"amount", "Сумма должна быть больше нуля."}
	}
	return Kopecks(total), nil
}

// FormatRublesCSV formats exact integer kopecks as a plain decimal string (e.g. "3200.50").
func FormatRublesCSV(k Kopecks) string {
	val := int64(k)
	sign := ""
	if val < 0 {
		sign = "-"
		val = -val
	}
	return fmt.Sprintf("%s%d.%02d", sign, val/100, val%100)
}

func FormatMonthRU(month time.Time) string {
	names := [...]string{"Январь", "Февраль", "Март", "Апрель", "Май", "Июнь",
		"Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"}
	return fmt.Sprintf("%s %d", names[month.Month()-1], month.Year())
}

// FormatRublesRU formats integer kopecks for Russian human-readable messages (e.g. "3 200 ₽" or "3 200,50 ₽").
func FormatRublesRU(k Kopecks) string {
	return FormatRublesTotalRU(big.NewInt(int64(k)))
}

func FormatRublesTotalRU(k *big.Int) string {
	digits := fmt.Sprintf("%03d", new(big.Int).Abs(k))
	whole, rem := digits[:len(digits)-2], digits[len(digits)-2:]
	sign := ""
	if k.Sign() < 0 {
		sign = "−"
	}
	var spaced strings.Builder
	for i, ch := range whole {
		if i > 0 && (len(whole)-i)%3 == 0 {
			spaced.WriteByte(' ')
		}
		spaced.WriteRune(ch)
	}
	if rem == "00" {
		return fmt.Sprintf("%s%s ₽", sign, spaced.String())
	}
	return fmt.Sprintf("%s%s,%s ₽", sign, spaced.String(), rem)
}

// FormatLitersCSV formats integer milliliters as a decimal string without trailing zeros.
func FormatLitersCSV(ml *int64) string {
	if ml == nil {
		return ""
	}
	whole := *ml / 1000
	frac := *ml % 1000
	if frac == 0 {
		return strconv.FormatInt(whole, 10)
	}
	s := fmt.Sprintf("%d.%03d", whole, frac)
	return strings.TrimRight(s, "0")
}

// DeltaPercent computes rounded integer percentage change from previous to current using exact big.Int math.
// Returns nil when previous is zero.
func DeltaPercent(delta, previous *big.Int) *int64 {
	pct := ExactDeltaPercent(delta, previous)
	if pct == nil {
		return nil
	}
	value := pct.Int64()
	return &value
}

func ExactDeltaPercent(delta, previous *big.Int) *big.Int {
	if previous == nil || previous.Sign() == 0 {
		return nil
	}
	absDelta := new(big.Int).Abs(delta)
	absPrev := new(big.Int).Abs(previous)
	pct := roundedRatio(absDelta, 100, absPrev)
	if delta.Sign() < 0 {
		pct.Neg(pct)
	}
	return pct
}

// ComputeComparisonPeriod picks a natural preceding period for a validated [from, to] range.
func ComputeComparisonPeriod(from, to string) (string, string) {
	start, err1 := time.Parse(time.DateOnly, from)
	end, err2 := time.Parse(time.DateOnly, to)
	if err1 != nil || err2 != nil || end.Before(start) {
		return from, to
	}
	// Full calendar year -> previous calendar year
	if start.Month() == time.January && start.Day() == 1 &&
		end.Month() == time.December && end.Day() == 31 && start.Year() == end.Year() {
		return fmt.Sprintf("%04d-01-01", start.Year()-1), fmt.Sprintf("%04d-12-31", start.Year()-1)
	}
	// Full calendar month(s): starts on 1st and ends on last day of month -> same number of preceding calendar months
	nextDay := end.AddDate(0, 0, 1)
	if start.Day() == 1 && nextDay.Day() == 1 {
		months := (end.Year()-start.Year())*12 + int(end.Month()-start.Month()) + 1
		prevStart := start.AddDate(0, -months, 0)
		prevEnd := start.AddDate(0, 0, -1)
		return prevStart.Format(time.DateOnly), prevEnd.Format(time.DateOnly)
	}
	// Arbitrary range -> immediately preceding range of equal inclusive length
	days := int(end.Sub(start)/(24*time.Hour)) + 1
	prevEnd := start.AddDate(0, 0, -1)
	prevStart := prevEnd.AddDate(0, 0, -(days - 1))
	return prevStart.Format(time.DateOnly), prevEnd.Format(time.DateOnly)
}
