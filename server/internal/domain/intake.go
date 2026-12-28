package domain

import (
	"strconv"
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

func MatchMaintenanceItems(items []MaintenanceItem, data IntakeData) []MaintenanceItem {
	if len(items) == 0 || data.IsItemizedReceipt() {
		return nil
	}
	hasStructured := hasStructuredWorkOrParts(data)
	if (data.Category == Fuel || data.Category == Wash || data.Category == Parking) && !hasStructured && !data.IsWorkOrder {
		return nil
	}

	matchedIDs := make(map[int64]bool, len(data.MatchedMaintenanceIDs))
	for _, id := range data.MatchedMaintenanceIDs {
		if id > 0 {
			matchedIDs[id] = true
		}
	}

	phrases := buildCandidatePhrases(data)
	if len(phrases) > 0 {
		for _, item := range items {
			if matchedIDs[item.ID] {
				continue
			}
			if matchesMaintenanceItem(item, phrases) {
				matchedIDs[item.ID] = true
			}
		}
	}

	if len(matchedIDs) == 0 {
		return nil
	}
	out := make([]MaintenanceItem, 0, len(matchedIDs))
	for _, item := range items {
		if matchedIDs[item.ID] {
			out = append(out, item)
		}
	}
	return out
}

func hasStructuredWorkOrParts(data IntakeData) bool {
	for _, w := range data.Works {
		if strings.TrimSpace(w.Title) != "" {
			return true
		}
	}
	for _, p := range data.Parts {
		if strings.TrimSpace(p.Name) != "" {
			return true
		}
	}
	return false
}

type tokenizedPhrase struct {
	tokens     []string
	stems      []string
	isWorkItem bool
	negated    bool
}

func newTokenizedPhrase(raw string, isWorkItem bool) tokenizedPhrase {
	tokens := tokenizeNormalized(raw)
	stems := make([]string, len(tokens))
	for i, tok := range tokens {
		stems[i] = russianStem(tok)
	}
	return tokenizedPhrase{
		tokens:     tokens,
		stems:      stems,
		isWorkItem: isWorkItem,
		negated:    clauseNegated(tokens),
	}
}

func clauseNegated(tokens []string) bool {
	for _, tok := range tokens {
		if tok == "не" || tok == "нет" || tok == "без" {
			return true
		}
	}
	return false
}

func buildCandidatePhrases(data IntakeData) []tokenizedPhrase {
	var phrases []tokenizedPhrase
	addClause := func(raw string, isWork bool) {
		raw = strings.TrimSpace(raw)
		if raw == "" {
			return
		}
		tp := newTokenizedPhrase(raw, isWork)
		if len(tp.tokens) == 0 {
			return
		}
		phrases = append(phrases, tp)
		for _, sub := range splitCoordinatedClauses(tp.tokens) {
			subTP := tokenizedPhrase{tokens: sub, stems: make([]string, len(sub)), negated: clauseNegated(sub) || tp.negated}
			for i, tok := range sub {
				subTP.stems[i] = russianStem(tok)
			}
			phrases = append(phrases, subTP)
		}
	}

	for _, w := range data.Works {
		for _, cl := range splitClauses(w.Title) {
			addClause(cl, true)
		}
	}
	for _, p := range data.Parts {
		for _, cl := range splitClauses(p.Name) {
			addClause(cl, false)
		}
	}
	for _, cl := range splitClauses(data.Comment) {
		addClause(cl, false)
	}
	for _, cl := range splitClauses(data.Transcript) {
		addClause(cl, false)
	}
	return phrases
}

func splitClauses(s string) []string {
	return strings.FieldsFunc(s, func(r rune) bool {
		switch r {
		case ';', '\n', '\r', '.', '!', '?', ',':
			return true
		}
		return false
	})
}

// splitCoordinatedClauses splits "A и B" only when both A and B contain independent maintenance nouns
// and the right side does not carry a trailing drivetrain qualifier ("масло и фильтр в акпп").
func splitCoordinatedClauses(tokens []string) [][]string {
	var parts [][]string
	start := 0
	for i, tok := range tokens {
		if tok != "и" && tok != "плюс" {
			continue
		}
		left := tokens[start:i]
		right := tokens[i+1:]
		if hasIndependentTargetNoun(left) && hasIndependentTargetNoun(right) && !startsWithFilterPlusDrivetrain(left, right) {
			parts = append(parts, left)
			start = i + 1
		}
	}
	if len(parts) == 0 {
		return nil
	}
	parts = append(parts, tokens[start:])
	return parts
}

func startsWithFilterPlusDrivetrain(left, right []string) bool {
	return containsOilNoun(left) && !hasEngineQualifier(left) && hasNonEngineOilSystem(right) && hasTokenPrefix(right, "фильтр")
}

func hasIndependentTargetNoun(tokens []string) bool {
	for _, tok := range tokens {
		if isOilNounToken(tok) || isPadNoun(tok) || isBeltNoun(tok) || isWiperBrushNoun(tok) {
			return true
		}
		for _, p := range []string{
			"фильтр", "диск", "жидкост", "тормозух", "антифриз", "тосол",
			"свеч", "грм", "аккумулятор", "акб", "шиномонтаж", "переобув",
			"шин", "резин", "развал", "схожден", "дворник", "техобслуживан",
			"осаго", "каско", "техосмотр", "налог", "суппорт", "заслонк", "стойк",
		} {
			if strings.HasPrefix(tok, p) {
				return true
			}
		}
	}
	return false
}

type maintenanceConcept struct {
	match         func(tp tokenizedPhrase) bool
	qualifiersFit func(itemTP, phraseTP tokenizedPhrase) bool
}

var maintenanceConcepts = []maintenanceConcept{
	{
		match: func(tp tokenizedPhrase) bool { return matchesEngineOil(tp.tokens) },
	},
	{
		match: func(tp tokenizedPhrase) bool { return matchesTransmissionOil(tp.tokens) },
	},
	{
		match: func(tp tokenizedPhrase) bool { return matchesOilFilter(tp.tokens) },
	},
	{
		match: func(tp tokenizedPhrase) bool { return matchesAirFilter(tp.tokens) },
	},
	{
		match: func(tp tokenizedPhrase) bool { return matchesCabinFilter(tp.tokens) },
	},
	{
		match: func(tp tokenizedPhrase) bool {
			return hasTokenPrefix(tp.tokens, "фильтр") && hasTokenPrefix(tp.tokens, "топлив")
		},
	},
	{
		match:         func(tp tokenizedPhrase) bool { return matchesBrakePads(tp.tokens) },
		qualifiersFit: axleCompatible,
	},
	{
		match: func(tp tokenizedPhrase) bool {
			return hasTokenPrefix(tp.tokens, "диск") && hasTokenPrefix(tp.tokens, "тормоз")
		},
		qualifiersFit: axleCompatible,
	},
	{
		match: func(tp tokenizedPhrase) bool { return matchesBrakeFluid(tp.tokens) },
	},
	{
		match: func(tp tokenizedPhrase) bool { return matchesCoolant(tp.tokens) },
	},
	{
		match: func(tp tokenizedPhrase) bool { return hasTokenPrefix(tp.tokens, "свеч") },
	},
	{
		match: func(tp tokenizedPhrase) bool {
			return hasExactToken(tp.tokens, "грм") || hasTokenPrefix(tp.tokens, "газораспредел")
		},
	},
	{
		match: func(tp tokenizedPhrase) bool {
			return hasTokenPrefix(tp.tokens, "аккумулятор") || hasExactToken(tp.tokens, "акб")
		},
	},
	{
		match: func(tp tokenizedPhrase) bool { return matchesTires(tp.tokens) },
	},
	{
		match: func(tp tokenizedPhrase) bool {
			return hasTokenPrefix(tp.tokens, "развал") || hasTokenPrefix(tp.tokens, "схожден")
		},
	},
	{
		match: func(tp tokenizedPhrase) bool { return matchesWipers(tp.tokens) },
	},
	{
		match: func(tp tokenizedPhrase) bool { return matchesPeriodicTO(tp.tokens, tp.isWorkItem) },
	},
	{
		match: func(tp tokenizedPhrase) bool {
			return hasExactToken(tp.tokens, "осаго") || hasTokenPrefix(tp.tokens, "автогражданк")
		},
	},
	{
		match: func(tp tokenizedPhrase) bool { return hasExactToken(tp.tokens, "каско") },
	},
	{
		match: func(tp tokenizedPhrase) bool {
			return hasTokenPrefix(tp.tokens, "техосмотр") ||
				(hasTokenPrefix(tp.tokens, "диагностическ") && hasTokenPrefix(tp.tokens, "карт"))
		},
	},
	{
		match: func(tp tokenizedPhrase) bool { return hasTokenPrefix(tp.tokens, "налог") },
	},
}

func matchesMaintenanceItem(item MaintenanceItem, phrases []tokenizedPhrase) bool {
	itemTP := newTokenizedPhrase(item.Title, true)
	if len(itemTP.tokens) == 0 {
		return false
	}

	var matchedConcepts []maintenanceConcept
	for _, c := range maintenanceConcepts {
		if c.match(itemTP) {
			matchedConcepts = append(matchedConcepts, c)
		}
	}

	if len(matchedConcepts) > 0 {
		for _, c := range matchedConcepts {
			for _, phrase := range phrases {
				if phrase.negated || !c.match(phrase) {
					continue
				}
				if c.qualifiersFit != nil && !c.qualifiersFit(itemTP, phrase) {
					continue
				}
				return true
			}
		}
		return false
	}

	return matchesCustomTitle(item, itemTP, phrases)
}

func matchesEngineOil(tokens []string) bool {
	if !containsOilNoun(tokens) {
		return false
	}
	// "Фильтр масла" without separate oil change work refers to the oil filter, not engine oil.
	if hasAdjacentPair(tokens, "фильтр", "масла") && countOilNouns(tokens) == 1 && !hasTokenPrefix(tokens, "моторн") {
		return false
	}
	if hasEngineQualifier(tokens) {
		return true
	}
	if hasNonEngineOilSystem(tokens) || hasBrakeOilPhrase(tokens) {
		return false
	}
	if hasOilHardwareNounOnly(tokens) {
		return false
	}
	return true
}

func hasEngineQualifier(tokens []string) bool {
	for _, tok := range tokens {
		if tok == "двс" || strings.HasPrefix(tok, "мотор") || strings.HasPrefix(tok, "двигат") || isEngineOilViscosity(tok) {
			return true
		}
	}
	return false
}

func isEngineOilViscosity(tok string) bool {
	for _, prefix := range []string{"0w", "5w", "10w", "15w"} {
		if strings.HasPrefix(tok, prefix) {
			return true
		}
	}
	return false
}

func hasNonEngineOilSystem(tokens []string) bool {
	if hasTransmissionQualifier(tokens) {
		return true
	}
	for _, tok := range tokens {
		if tok == "гур" || isBoxNoun(tok) {
			return true
		}
		for _, p := range []string{
			"редуктор", "раздатк", "халдекс", "haldex", "дифференциал",
			"мост", "гидроусилител", "эур", "компрессор",
		} {
			if strings.HasPrefix(tok, p) {
				return true
			}
		}
	}
	return false
}

func hasTransmissionQualifier(tokens []string) bool {
	for _, tok := range tokens {
		if tok == "акпп" || tok == "мкпп" || tok == "кпп" || tok == "ркпп" ||
			tok == "cvt" || tok == "dsg" || tok == "дсг" || tok == "atf" || isBoxNoun(tok) {
			return true
		}
		if strings.HasPrefix(tok, "вариатор") || strings.HasPrefix(tok, "трансмисси") {
			return true
		}
	}
	return false
}

func hasBrakeOilPhrase(tokens []string) bool {
	if !hasTokenPrefix(tokens, "тормоз") {
		return false
	}
	for _, tok := range tokens {
		if isPadNoun(tok) || strings.HasPrefix(tok, "диск") || strings.HasPrefix(tok, "суппорт") ||
			strings.HasPrefix(tok, "шланг") || strings.HasPrefix(tok, "барабан") || strings.HasPrefix(tok, "цилиндр") {
			return false
		}
	}
	return true
}

func hasOilHardwareNounOnly(tokens []string) bool {
	for _, tok := range tokens {
		for _, p := range []string{"насос", "датчик", "радиатор", "поддон", "сальник", "щуп", "колпачк"} {
			if strings.HasPrefix(tok, p) {
				return true
			}
		}
	}
	return false
}

func matchesTransmissionOil(tokens []string) bool {
	if !hasTransmissionQualifier(tokens) {
		return false
	}
	return containsOilNoun(tokens) || hasTokenPrefix(tokens, "жидкост") || hasExactToken(tokens, "atf")
}

func matchesOilFilter(tokens []string) bool {
	if !hasTokenPrefix(tokens, "фильтр") {
		return false
	}
	if hasTransmissionQualifier(tokens) && !hasEngineQualifier(tokens) && !hasTokenPrefix(tokens, "двс") {
		return false
	}
	return hasTokenPrefix(tokens, "маслян") || hasAdjacentPair(tokens, "фильтр", "масла")
}

func matchesAirFilter(tokens []string) bool {
	if !hasTokenPrefix(tokens, "фильтр") || !hasTokenPrefix(tokens, "воздушн") {
		return false
	}
	// Dealer wording "фильтр воздушный салона" refers to cabin filter unless coordinated ("воздушный и салонный").
	if hasTokenPrefix(tokens, "салон") && !hasExactToken(tokens, "и") && !hasEngineQualifier(tokens) {
		return false
	}
	return true
}

func matchesCabinFilter(tokens []string) bool {
	return hasTokenPrefix(tokens, "фильтр") && hasTokenPrefix(tokens, "салон")
}

func matchesBrakePads(tokens []string) bool {
	for _, tok := range tokens {
		if isPadNoun(tok) {
			if tok == "колодка" && !hasTokenPrefix(tokens, "тормоз") {
				continue
			}
			return true
		}
	}
	return false
}

func matchesBrakeFluid(tokens []string) bool {
	if hasTokenPrefix(tokens, "тормозух") {
		return true
	}
	return hasTokenPrefix(tokens, "тормоз") && (hasTokenPrefix(tokens, "жидкост") || (containsOilNoun(tokens) && hasBrakeOilPhrase(tokens)))
}

func matchesCoolant(tokens []string) bool {
	if hasTokenPrefix(tokens, "антифриз") || hasTokenPrefix(tokens, "тосол") {
		return true
	}
	return hasTokenPrefix(tokens, "охлаждающ") && hasTokenPrefix(tokens, "жидкост")
}

func matchesTires(tokens []string) bool {
	if hasTokenPrefix(tokens, "шиномонтаж") || hasTokenPrefix(tokens, "переобув") {
		return true
	}
	for _, tok := range tokens {
		if isTireNoun(tok) {
			return true
		}
	}
	if hasTokenPrefix(tokens, "резин") {
		for _, excl := range []string{"дворник", "стеклоочист", "стабилизатор", "уплотнител", "глушител", "педал", "коврик"} {
			if hasTokenPrefix(tokens, excl) {
				return false
			}
		}
		return true
	}
	return false
}

func matchesWipers(tokens []string) bool {
	if hasTokenPrefix(tokens, "дворник") {
		return true
	}
	hasBrush := false
	for _, tok := range tokens {
		if isWiperBrushNoun(tok) {
			hasBrush = true
			break
		}
	}
	if !hasBrush {
		return false
	}
	if hasTokenPrefix(tokens, "генератор") || hasTokenPrefix(tokens, "стартер") {
		return false
	}
	return hasTokenPrefix(tokens, "стеклоочист") || hasTokenPrefix(tokens, "лобов") || hasTokenPrefix(tokens, "задн") || len(tokens) <= 3
}

func matchesPeriodicTO(tokens []string, allowStandaloneTO bool) bool {
	if hasTokenPrefix(tokens, "техобслуживан") {
		return true
	}
	if hasTokenPrefix(tokens, "техническ") && hasTokenPrefix(tokens, "обслуживан") {
		return true
	}
	if allowStandaloneTO && len(tokens) == 1 && tokens[0] == "то" {
		return true
	}
	for i, tok := range tokens {
		if strings.HasPrefix(tok, "то") && len(tok) > 2 {
			if n, err := strconv.Atoi(strings.TrimPrefix(tok, "то")); err == nil && n >= 0 && n <= 30 {
				return true
			}
		}
		if tok != "то" {
			continue
		}
		if i+1 < len(tokens) {
			next := strings.TrimPrefix(tokens[i+1], "№")
			if n, err := strconv.Atoi(next); err == nil && n >= 0 && n <= 30 {
				return true
			}
		}
		if i > 0 {
			prev := tokens[i-1]
			for _, q := range []string{"планов", "регламентн", "годов", "очередн", "прохожден", "прошел", "прошли", "сделал"} {
				if strings.HasPrefix(prev, q) {
					return true
				}
			}
		}
	}
	return false
}

func axleCompatible(itemTP, phraseTP tokenizedPhrase) bool {
	itemFront, itemRear := hasTokenPrefix(itemTP.tokens, "передн"), hasTokenPrefix(itemTP.tokens, "задн")
	phraseFront, phraseRear := hasTokenPrefix(phraseTP.tokens, "передн"), hasTokenPrefix(phraseTP.tokens, "задн")

	if itemFront && !itemRear && phraseRear && !phraseFront {
		return false
	}
	if itemRear && !itemFront && phraseFront && !phraseRear {
		return false
	}
	return true
}

func sideCompatible(itemTP, phraseTP tokenizedPhrase) bool {
	if !axleCompatible(itemTP, phraseTP) {
		return false
	}
	itemLeft, itemRight := hasTokenPrefix(itemTP.tokens, "лев"), hasTokenPrefix(itemTP.tokens, "прав")
	phraseLeft, phraseRight := hasTokenPrefix(phraseTP.tokens, "лев"), hasTokenPrefix(phraseTP.tokens, "прав")
	if itemLeft && !itemRight && phraseRight && !phraseLeft {
		return false
	}
	if itemRight && !itemLeft && phraseLeft && !phraseRight {
		return false
	}
	return true
}

func matchesCustomTitle(item MaintenanceItem, itemTP tokenizedPhrase, phrases []tokenizedPhrase) bool {
	var allStems, coreStems []string
	seen := make(map[string]bool)
	for i, tok := range itemTP.tokens {
		if customStopwords[tok] {
			continue
		}
		stem := itemTP.stems[i]
		if !isSignificantStem(tok, stem) || seen[stem] {
			continue
		}
		seen[stem] = true
		allStems = append(allStems, stem)
		if !isPositionalStem(stem) {
			coreStems = append(coreStems, stem)
		}
	}
	if len(allStems) == 0 {
		return false
	}

	for _, phrase := range phrases {
		if phrase.negated || !sideCompatible(itemTP, phrase) {
			continue
		}
		// Never match a non-document service item against document-only phrases unless title matched.
		if item.Kind != MaintenanceDocument && isPureDocumentPhrase(phrase.tokens) {
			continue
		}

		matchedAll := countMatchingStems(allStems, phrase.stems)
		if len(allStems) == 1 {
			if utf8.RuneCountInString(allStems[0]) >= 4 || isAutomotiveAcronym(allStems[0]) {
				if matchedAll == 1 {
					return true
				}
			}
			continue
		}
		if matchedAll == len(allStems) {
			return true
		}
		if len(coreStems) >= 2 && countMatchingStems(coreStems, phrase.stems) >= 2 {
			return true
		}
	}
	return false
}

func isPureDocumentPhrase(tokens []string) bool {
	return hasExactToken(tokens, "осаго") || hasExactToken(tokens, "каско") ||
		hasTokenPrefix(tokens, "техосмотр") ||
		(hasTokenPrefix(tokens, "диагностическ") && hasTokenPrefix(tokens, "карт"))
}

func countMatchingStems(needles, haystack []string) int {
	count := 0
	for _, n := range needles {
		for _, h := range haystack {
			if stemsMatch(n, h) {
				count++
				break
			}
		}
	}
	return count
}

func stemsMatch(a, b string) bool {
	if a == b {
		return true
	}
	minLen := min(utf8.RuneCountInString(a), utf8.RuneCountInString(b))
	if minLen >= 5 && (strings.HasPrefix(a, b) || strings.HasPrefix(b, a)) {
		return true
	}
	return false
}

func isSignificantStem(tok, stem string) bool {
	if isAutomotiveAcronym(tok) {
		return true
	}
	for _, r := range tok {
		if unicode.IsDigit(r) {
			return false
		}
	}
	return utf8.RuneCountInString(stem) >= 3
}

func isAutomotiveAcronym(tok string) bool {
	switch tok {
	case "гур", "эур", "егр", "egr", "пневм", "тнвд", "дсг", "dsg", "cvt", "atf", "abs", "абс", "esp":
		return true
	}
	return false
}

func isPositionalStem(stem string) bool {
	for _, p := range []string{"передн", "задн", "лев", "прав", "верхн", "нижн"} {
		if strings.HasPrefix(stem, p) {
			return true
		}
	}
	return false
}

var customStopwords = map[string]bool{
	"в": true, "во": true, "на": true, "и": true, "с": true, "со": true,
	"по": true, "для": true, "из": true, "к": true, "ко": true, "от": true,
	"у": true, "за": true, "под": true, "над": true, "при": true, "без": true,
	"или": true, "до": true, "после": true, "через": true,
	"замена": true, "заменить": true, "заменой": true, "поменял": true, "поменять": true,
	"смена": true, "сменить": true, "проверка": true, "проверить": true,
	"осмотр": true, "контроль": true, "обслуживание": true, "ремонт": true,
	"установка": true, "снятие": true, "работы": true, "работа": true,
	"комплект": true, "плановая": true, "плановое": true, "плановый": true,
	"регулярная": true, "регулярное": true, "регулярный": true,
	"автомобиля": true, "автомобиль": true, "авто": true, "машины": true,
}

func isOilNounToken(tok string) bool {
	switch tok {
	case "масло", "масла", "маслу", "маслом", "масле", "масел", "маслам", "маслами", "маслах":
		return true
	}
	return false
}

func containsOilNoun(tokens []string) bool {
	for _, tok := range tokens {
		if isOilNounToken(tok) {
			return true
		}
	}
	return false
}

func countOilNouns(tokens []string) int {
	n := 0
	for _, tok := range tokens {
		if isOilNounToken(tok) {
			n++
		}
	}
	return n
}

func isPadNoun(tok string) bool {
	return tok == "колодок" || strings.HasPrefix(tok, "колодк")
}

func isBoxNoun(tok string) bool {
	return tok == "коробок" || strings.HasPrefix(tok, "коробк")
}

func isBeltNoun(tok string) bool {
	return tok == "ремень" || strings.HasPrefix(tok, "ремн")
}

func isWiperBrushNoun(tok string) bool {
	return tok == "щеток" || strings.HasPrefix(tok, "щетк")
}

func isTireNoun(tok string) bool {
	switch tok {
	case "шина", "шины", "шин", "шину", "шине", "шиной", "шинам", "шинами", "шинах":
		return true
	}
	return false
}

func hasTokenPrefix(tokens []string, prefix string) bool {
	for _, tok := range tokens {
		if strings.HasPrefix(tok, prefix) {
			return true
		}
	}
	return false
}

func hasExactToken(tokens []string, target string) bool {
	for _, tok := range tokens {
		if tok == target {
			return true
		}
	}
	return false
}

func hasAdjacentPair(tokens []string, firstPrefix, secondExact string) bool {
	for i := 0; i+1 < len(tokens); i++ {
		if strings.HasPrefix(tokens[i], firstPrefix) && tokens[i+1] == secondExact {
			return true
		}
	}
	return false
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

var irregularStems = map[string]string{
	"стоек":   "стойк",
	"колодок": "колодк",
	"щеток":   "щетк",
	"ремень":  "ремн",
	"ремня":   "ремн",
	"ремню":   "ремн",
	"ремнем":  "ремн",
	"ремне":   "ремн",
	"ремни":   "ремн",
	"ремней":  "ремн",
	"ремням":  "ремн",
	"ремнями": "ремн",
	"ремнях":  "ремн",
	"коробок": "коробк",
	"масел":   "масл",
	"стекол":  "стекл",
	"колец":   "кольц",
}

var russianInflections = []string{
	"остями", "остях", "остей",
	"ьного", "ьному", "ьными", "ьным", "ьных", "ьной", "ьная", "ьное", "ьные", "ьный", "ьном", "ьную",
	"ного", "ному", "ными", "ным", "ных", "ной", "ная", "ное", "ные", "ный", "ном", "ную",
	"ского", "скому", "скими", "ским", "ских", "ской", "ская", "ское", "ские", "ский", "ском", "скую",
	"ями", "ами", "ого", "его", "ому", "ему", "иях", "иям", "ием",
	"ах", "ях", "ов", "ев", "ей", "ий", "ый", "ой", "ая", "яя", "ое", "ее", "ие", "ые",
	"ам", "ям", "ом", "ем", "ую", "юю", "ии", "ия", "ью", "ию",
	"а", "я", "о", "е", "ы", "и", "у", "ю", "ь",
}

func russianStem(word string) string {
	if mapped, ok := irregularStems[word]; ok {
		return mapped
	}
	n := utf8.RuneCountInString(word)
	if n <= 3 {
		return word
	}
	for _, suf := range russianInflections {
		if strings.HasSuffix(word, suf) {
			trimmed := strings.TrimSuffix(word, suf)
			rem := utf8.RuneCountInString(trimmed)
			if rem >= 4 || (n == 4 && rem >= 3) {
				return trimmed
			}
		}
	}
	return word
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
