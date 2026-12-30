package domain

import (
	"strings"
	"unicode"
	"unicode/utf8"
)

type IntakeWorkItem struct {
	Title  string   `json:"title"`
	Amount *Kopecks `json:"amountKopecks,omitempty"`
}

type IntakePartItem struct {
	Name   string   `json:"name"`
	Amount *Kopecks `json:"amountKopecks,omitempty"`
}

type IntakeData struct {
	Source                EntrySource      `json:"source,omitempty"`
	Transcript            string           `json:"transcript,omitempty"`
	Category              Category         `json:"category,omitempty"`
	Amount                Kopecks          `json:"amountKopecks,omitempty"`
	LitersML              *int64           `json:"litersMl,omitempty"`
	OdometerKm            *int64           `json:"odometerKm,omitempty"`
	Date                  string           `json:"date,omitempty"`
	Comment               string           `json:"comment,omitempty"`
	IsWorkOrder           bool             `json:"isWorkOrder,omitempty"`
	Works                 []IntakeWorkItem `json:"works,omitempty"`
	Parts                 []IntakePartItem `json:"parts,omitempty"`
	MatchedMaintenanceIDs []int64          `json:"matchedMaintenanceIds,omitempty"`
	ReceiptItems          []ReceiptItem    `json:"-"` // Local recognition only. Amount is the printed total.
	ReceiptNeedsReview    bool             `json:"-"`
}

func (d IntakeData) IsItemizedReceipt() bool {
	return d.ReceiptNeedsReview || len(d.ReceiptItems) > 0
}

// Expenses keeps the document total out of the journal for itemized receipts.
// Telegram has no line editor, so only reconciled, fully classified receipts
// can be committed automatically.
func (d IntakeData) Expenses() ([]Expense, error) {
	if d.ReceiptNeedsReview {
		return nil, &ValidationError{"receiptItems", "Не вижу цену каждой покупки. Ничего не записал. Пришлите расходы на машину отдельно, например «бензин 2400, омывайка 350»."}
	}
	if len(d.ReceiptItems) == 0 {
		if d.Amount <= 0 {
			return nil, nil
		}
		expense := Expense{
			Date: d.Date, Category: d.Category, Amount: d.Amount,
			LitersML: d.LitersML, OdometerKm: d.OdometerKm,
			Comment: BuildIntakeComment(d), Source: d.Source,
		}
		if expense.Category == Fuel && (d.Source == Photo || d.Source == QR) {
			expense.IsFullTank, expense.TankStatus = false, TankUnknown
		}
		return []Expense{expense}, nil
	}

	var total Kopecks
	var expenses []Expense
	for _, item := range d.ReceiptItems {
		total += item.Amount
		if item.Personal {
			continue
		}
		if !item.Category.Valid() {
			return nil, &ValidationError{"receiptItems", "Не все покупки удалось определить. Ничего не записал. Пришлите только расходы на машину с ценами."}
		}
		expense := Expense{
			Date: d.Date, Category: item.Category, Amount: item.Amount,
			LitersML: item.LitersML, Comment: item.Name, Source: d.Source,
		}
		if item.Category == Fuel && (d.Source == Photo || d.Source == QR) {
			expense.IsFullTank, expense.TankStatus = false, TankUnknown
		}
		expenses = append(expenses, expense)
	}
	if d.Amount != total {
		return nil, &ValidationError{"receiptItems", "Не удалось сверить покупки с итогом чека. Ничего не записал. Пришлите только расходы на машину с ценами."}
	}
	if len(expenses) == 0 {
		return nil, &ValidationError{"receiptItems", "В чеке только личные покупки. Ничего не записал."}
	}
	reading := 0
	for i, expense := range expenses {
		if expense.Category == Fuel {
			reading = i
			break
		}
	}
	expenses[reading].OdometerKm = d.OdometerKm
	return expenses, nil
}

type MaintenanceSnapshot struct {
	ItemID             int64   `json:"itemId"`
	LastDoneDate       *string `json:"lastDoneDate,omitempty"`
	LastDoneOdometerKm *int64  `json:"lastDoneOdometerKm,omitempty"`
	DueDate            *string `json:"dueDate,omitempty"`
	DueOdometerKm      *int64  `json:"dueOdometerKm,omitempty"`
}

type MaintenanceUpdate struct {
	Item MaintenanceItem `json:"item"`
}

type IntakeCommitResult struct {
	BatchID            int64               `json:"batchId,omitempty"`
	Expense            *Expense            `json:"expense,omitempty"`
	ServiceLogs        []ServiceLog        `json:"serviceLogs,omitempty"`
	UpdatedMaintenance []MaintenanceUpdate `json:"updatedMaintenance,omitempty"`
	Reading            *Reading            `json:"reading,omitempty"`
	Car                Car                 `json:"car"`
}

type UndoIntakeResult struct {
	DeletedFiles        []string          `json:"deletedFiles,omitempty"`
	ExpenseDeleted      bool              `json:"expenseDeleted"`
	ServiceLogsDeleted  int               `json:"serviceLogsDeleted"`
	RestoredMaintenance []MaintenanceItem `json:"restoredMaintenance,omitempty"`
}

const maxExpenseCommentRunes = 500

func BuildIntakeComment(data IntakeData) string {
	works := collectUniqueLabels(len(data.Works), func(i int) string { return data.Works[i].Title })
	parts := collectUniqueLabels(len(data.Parts), func(i int) string { return data.Parts[i].Name })
	comment := strings.TrimSpace(data.Comment)

	if len(works) == 0 && len(parts) == 0 {
		return capRunes(comment, maxExpenseCommentRunes)
	}

	var sections []string
	if len(works) > 0 {
		sections = append(sections, "Работы: "+strings.Join(works, ", "))
	}
	if len(parts) > 0 {
		sections = append(sections, "Запчасти: "+strings.Join(parts, ", "))
	}
	structured := strings.Join(sections, "; ")

	if comment != "" && isDistinctComment(structured, works, parts, comment) {
		structured += "; " + comment
	}
	return capRunes(structured, maxExpenseCommentRunes)
}

func collectUniqueLabels(n int, at func(int) string) []string {
	if n == 0 {
		return nil
	}
	seen := make(map[string]bool, n)
	out := make([]string, 0, n)
	for i := range n {
		val := collapseSpaces(at(i))
		if val == "" {
			continue
		}
		key := normalizeIntakeText(val)
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, val)
	}
	return out
}

func isDistinctComment(structured string, works, parts []string, comment string) bool {
	normComment := normalizeIntakeText(comment)
	if normComment == "" {
		return false
	}
	normStructured := normalizeIntakeText(structured)
	if strings.Contains(normStructured, normComment) {
		return false
	}
	for _, w := range works {
		if normComment == normalizeIntakeText(w) {
			return false
		}
	}
	for _, p := range parts {
		if normComment == normalizeIntakeText(p) {
			return false
		}
	}
	allCovered := true
	for _, w := range works {
		if nw := normalizeIntakeText(w); nw != "" && !strings.Contains(normComment, nw) {
			allCovered = false
			break
		}
	}
	if allCovered {
		for _, p := range parts {
			if np := normalizeIntakeText(p); np != "" && !strings.Contains(normComment, np) {
				allCovered = false
				break
			}
		}
	}
	if allCovered && (strings.Contains(normComment, "работ") || strings.Contains(normComment, "запчаст")) {
		return false
	}
	return true
}

func collapseSpaces(s string) string {
	return strings.Join(strings.Fields(s), " ")
}

func capRunes(s string, limit int) string {
	if utf8.RuneCountInString(s) <= limit {
		return s
	}
	runes := []rune(s)[:limit]
	return strings.TrimRightFunc(string(runes), unicode.IsSpace)
}

func normalizeIntakeText(raw string) string {
	return strings.Join(tokenizeNormalized(raw), " ")
}

func tokenizeNormalized(raw string) []string {
	var rawTokens []string
	var cur []rune
	flush := func() {
		if len(cur) > 0 {
			rawTokens = append(rawTokens, foldTokenScript(cur))
			cur = cur[:0]
		}
	}

	for _, r := range raw {
		if r == 'ё' || r == 'Ё' {
			r = 'е'
		}
		if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '-' {
			cur = append(cur, r)
		} else {
			flush()
		}
	}
	flush()

	tokens := make([]string, 0, len(rawTokens))
	for _, rt := range rawTokens {
		rt = strings.Trim(rt, "-")
		if rt == "" {
			continue
		}
		// Strip Russian indefinite particle "-то" ("что-то", "какой-то", "где-то") so it never splits into standalone "то".
		if before, ok := strings.CutSuffix(rt, "-то"); ok && isIndefiniteBase(before) {
			tokens = append(tokens, before)
			continue
		}
		for _, part := range strings.Split(rt, "-") {
			if part != "" {
				tokens = append(tokens, part)
			}
		}
	}
	return tokens
}

func isIndefiniteBase(w string) bool {
	switch w {
	case "что", "кто", "где", "как", "куда", "когда", "откуда", "почему", "зачем",
		"какой", "какая", "какое", "какие", "какого", "какому", "каким", "каких", "чей", "чья", "чье":
		return true
	}
	return false
}

// foldTokenScript lowercases and folds mixed/homoglyph Latin lookalikes into Cyrillic
// while keeping genuine Latin automotive tokens (e.g. "atf", "cvt", "dsg", "5w30", "haldex") in Latin.
func foldTokenScript(runes []rune) string {
	hasNonHomoglyphLatin := false
	for _, r := range runes {
		if isASCIIAlpha(r) && cyrillicHomoglyph(r) == 0 {
			hasNonHomoglyphLatin = true
			break
		}
	}

	var b strings.Builder
	b.Grow(len(runes) * 2)
	for _, r := range runes {
		if !hasNonHomoglyphLatin && isASCIIAlpha(r) {
			if mapped := cyrillicHomoglyph(r); mapped != 0 {
				b.WriteRune(mapped)
				continue
			}
		}
		b.WriteRune(unicode.ToLower(r))
	}
	return b.String()
}

func isASCIIAlpha(r rune) bool {
	return (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z')
}

func cyrillicHomoglyph(r rune) rune {
	switch r {
	case 'A', 'a':
		return 'а'
	case 'B':
		return 'в'
	case 'C', 'c':
		return 'с'
	case 'E', 'e':
		return 'е'
	case 'H':
		return 'н'
	case 'K', 'k':
		return 'к'
	case 'M', 'm':
		return 'м'
	case 'O', 'o':
		return 'о'
	case 'P', 'p':
		return 'р'
	case 'T', 't':
		return 'т'
	case 'X', 'x':
		return 'х'
	case 'Y', 'y':
		return 'у'
	}
	return 0
}

type BatchExpenseDraft struct {
	Category      Category
	AmountKopecks Kopecks
	LitersML      *int64
	OdometerKm    *int64
	FullTank      bool
	Date          string
	Place         string
	Comment       string
	Warnings      []string
}
