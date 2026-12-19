package domain

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

type WatchKind string

const (
	WatchExpense  WatchKind = "expense"
	WatchFuel     WatchKind = "fuel"
	WatchOdometer WatchKind = "odometer"
	WatchSymptom  WatchKind = "symptom"
)

const (
	WatchTankFull    = "Полный бак"
	WatchTankPartial = "Частичная заправка"
	WatchTankPrompt  = "Полный бак или частичная заправка?"
)

var watchCategories = []Category{
	Service,
	Wash,
	Parking,
	Insurance,
	TireExpense,
	Other,
}

var watchWellKnownFields = map[string]struct{}{
	"category":   {},
	"amountRub":  {},
	"liters":     {},
	"odometerKm": {},
	"tank":       {},
	"text":       {},
}

func (k WatchKind) Valid() bool {
	switch k {
	case WatchExpense, WatchFuel, WatchOdometer, WatchSymptom:
		return true
	}
	return false
}

func WatchCategoryChoices() []string {
	out := make([]string, len(watchCategories))
	for i, c := range watchCategories {
		out[i] = CategoryLabelRU(c)
	}
	return out
}

func WatchTankChoices() []string {
	return []string{WatchTankFull, WatchTankPartial}
}

func ParseWatchCategoryRU(raw string) (Category, bool) {
	label := strings.TrimSpace(raw)
	for _, c := range watchCategories {
		if CategoryLabelRU(c) == label {
			return c, true
		}
	}
	return "", false
}

type WatchField struct {
	Key     string   `json:"key"`
	Label   string   `json:"label"`
	Prompt  string   `json:"prompt"`
	Value   string   `json:"value"`
	Choices []string `json:"choices,omitempty"`
}

type WatchPayload struct {
	Kind       WatchKind `json:"kind"`
	Date       string    `json:"date"`
	Category   Category  `json:"category,omitempty"`
	Amount     Kopecks   `json:"amountKopecks,omitempty"`
	LitersML   *int64    `json:"litersMl,omitempty"`
	OdometerKm *int64    `json:"odometerKm,omitempty"`
	IsFullTank bool      `json:"isFullTank,omitempty"`
	Note       string    `json:"note,omitempty"`
}

func (p WatchPayload) CanonicalJSON() (string, error) {
	raw, err := json.Marshal(p)
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

func (p WatchPayload) Summary() string {
	switch p.Kind {
	case WatchExpense:
		return fmt.Sprintf("%s · %s", CategoryLabelRU(p.Category), FormatRublesRU(p.Amount))
	case WatchFuel:
		tank := WatchTankPartial
		if p.IsFullTank {
			tank = WatchTankFull
		}
		var parts []string
		parts = append(parts, CategoryLabelRU(Fuel), FormatRublesRU(p.Amount))
		if p.LitersML != nil {
			parts = append(parts, FormatWatchLiters(*p.LitersML)+" л")
		}
		if p.OdometerKm != nil {
			parts = append(parts, FormatOdometerRU(*p.OdometerKm))
		}
		parts = append(parts, tank)
		return strings.Join(parts, " · ")
	case WatchOdometer:
		if p.OdometerKm != nil {
			return "Пробег · " + FormatOdometerRU(*p.OdometerKm)
		}
		return "Пробег"
	case WatchSymptom:
		note := p.Note
		if runes := []rune(note); len(runes) > 60 {
			note = string(runes[:59]) + "…"
		}
		return "Симптом · " + note
	default:
		return string(p.Kind)
	}
}

func WatchFieldsForExpense(category Category, amount Kopecks) []WatchField {
	catVal := ""
	if category.Valid() && category != Fuel {
		catVal = CategoryLabelRU(category)
	}
	amountVal := ""
	if amount > 0 {
		amountVal = FormatWatchRubles(amount)
	}
	return []WatchField{
		{
			Key:     "category",
			Label:   "Категория",
			Prompt:  "Выберите категорию",
			Value:   catVal,
			Choices: WatchCategoryChoices(),
		},
		{
			Key:    "amountRub",
			Label:  "Сумма",
			Prompt: "Сумма в рублях",
			Value:  amountVal,
		},
	}
}

func WatchFieldsForFuel(amount Kopecks, litersML, odometerKm *int64, tank string) []WatchField {
	amountVal := ""
	if amount > 0 {
		amountVal = FormatWatchRubles(amount)
	}
	litersVal := ""
	if litersML != nil && *litersML > 0 {
		litersVal = FormatWatchLiters(*litersML)
	}
	odoVal := ""
	if odometerKm != nil && *odometerKm > 0 {
		odoVal = strconv.FormatInt(*odometerKm, 10)
	}
	return []WatchField{
		{
			Key:    "amountRub",
			Label:  "Сумма",
			Prompt: "Сумма в рублях",
			Value:  amountVal,
		},
		{
			Key:    "liters",
			Label:  "Литры",
			Prompt: "Сколько литров?",
			Value:  litersVal,
		},
		{
			Key:    "odometerKm",
			Label:  "Пробег",
			Prompt: "Пробег в км",
			Value:  odoVal,
		},
		{
			Key:     "tank",
			Label:   "Бак",
			Prompt:  WatchTankPrompt,
			Value:   tank,
			Choices: WatchTankChoices(),
		},
	}
}

func WatchFieldsForOdometer(odometerKm *int64) []WatchField {
	odoVal := ""
	if odometerKm != nil && *odometerKm > 0 {
		odoVal = strconv.FormatInt(*odometerKm, 10)
	}
	return []WatchField{
		{
			Key:    "odometerKm",
			Label:  "Пробег",
			Prompt: "Пробег в км",
			Value:  odoVal,
		},
	}
}

func WatchFieldsForSymptom(note string) []WatchField {
	return []WatchField{
		{
			Key:    "text",
			Label:  "Симптом",
			Prompt: "Что вы заметили?",
			Value:  strings.TrimSpace(note),
		},
	}
}

func ValidateWatchPrepare(kind WatchKind, date, latestDate string, fields map[string]string) (WatchPayload, error) {
	if !kind.Valid() {
		return WatchPayload{}, &ValidationError{"kind", "Укажите допустимый тип записи."}
	}
	date = strings.TrimSpace(date)
	if err := ValidateDate("date", date); err != nil {
		return WatchPayload{}, err
	}
	if date > latestDate {
		return WatchPayload{}, &ValidationError{"date", "Дата не может быть в будущем."}
	}
	if fields == nil {
		return WatchPayload{}, &ValidationError{"fields", "Укажите поля записи."}
	}

	allowed := watchAllowedFields(kind)
	for k, v := range fields {
		if _, known := watchWellKnownFields[k]; !known {
			return WatchPayload{}, &ValidationError{k, "Неизвестное поле записи."}
		}
		if _, ok := allowed[k]; !ok && strings.TrimSpace(v) != "" {
			return WatchPayload{}, &ValidationError{k, "Поле не используется для этого типа записи."}
		}
	}

	payload := WatchPayload{Kind: kind, Date: date}
	switch kind {
	case WatchExpense:
		cat, ok := ParseWatchCategoryRU(fields["category"])
		if !ok {
			return WatchPayload{}, &ValidationError{"category", "Выберите категорию расхода."}
		}
		amount, err := ParseWatchRubles(fields["amountRub"])
		if err != nil {
			return WatchPayload{}, err
		}
		payload.Category = cat
		payload.Amount = amount
		payload.IsFullTank = true
		if err := ValidateExpense(Expense{
			Date:       payload.Date,
			Category:   payload.Category,
			Amount:     payload.Amount,
			IsFullTank: true,
			Source:     Voice,
		}); err != nil {
			return WatchPayload{}, err
		}
	case WatchFuel:
		amount, err := ParseWatchRubles(fields["amountRub"])
		if err != nil {
			return WatchPayload{}, err
		}
		litersML, err := ParseWatchLiters(fields["liters"])
		if err != nil {
			return WatchPayload{}, err
		}
		odoKm, err := ParseWatchOdometer(fields["odometerKm"])
		if err != nil {
			return WatchPayload{}, err
		}
		tank := strings.TrimSpace(fields["tank"])
		if tank != WatchTankFull && tank != WatchTankPartial {
			return WatchPayload{}, &ValidationError{"tank", WatchTankPrompt}
		}
		payload.Category = Fuel
		payload.Amount = amount
		payload.LitersML = &litersML
		payload.OdometerKm = &odoKm
		payload.IsFullTank = tank == WatchTankFull
		if err := ValidateExpense(Expense{
			Date:       payload.Date,
			Category:   Fuel,
			Amount:     payload.Amount,
			LitersML:   payload.LitersML,
			OdometerKm: payload.OdometerKm,
			IsFullTank: payload.IsFullTank,
			Source:     Voice,
		}); err != nil {
			return WatchPayload{}, err
		}
	case WatchOdometer:
		odoKm, err := ParseWatchOdometer(fields["odometerKm"])
		if err != nil {
			return WatchPayload{}, err
		}
		if err := ValidateReading(odoKm, payload.Date); err != nil {
			return WatchPayload{}, err
		}
		payload.OdometerKm = &odoKm
	case WatchSymptom:
		note := strings.TrimSpace(fields["text"])
		if err := ValidateSymptom(Symptom{Date: payload.Date, Note: note}); err != nil {
			if ve, ok := err.(*ValidationError); ok && ve.Field == "note" {
				return WatchPayload{}, &ValidationError{"text", ve.Message}
			}
			return WatchPayload{}, err
		}
		payload.Note = note
	}
	return payload, nil
}

func watchAllowedFields(kind WatchKind) map[string]struct{} {
	switch kind {
	case WatchExpense:
		return map[string]struct{}{"category": {}, "amountRub": {}}
	case WatchFuel:
		return map[string]struct{}{"amountRub": {}, "liters": {}, "odometerKm": {}, "tank": {}}
	case WatchOdometer:
		return map[string]struct{}{"odometerKm": {}}
	case WatchSymptom:
		return map[string]struct{}{"text": {}}
	default:
		return nil
	}
}

func FormatWatchRubles(k Kopecks) string {
	val := int64(k)
	if val%100 == 0 {
		return strconv.FormatInt(val/100, 10)
	}
	return fmt.Sprintf("%d,%02d", val/100, val%100)
}

func FormatWatchLiters(ml int64) string {
	return strings.Replace(FormatLitersCSV(&ml), ".", ",", 1)
}

func ParseWatchRubles(raw string) (Kopecks, error) {
	return ParseAutomationRubles(normalizeWatchNumberInput(raw))
}

func ParseWatchLiters(raw string) (int64, error) {
	return ParseAutomationLiters(normalizeWatchNumberInput(raw))
}

func ParseWatchOdometer(raw string) (int64, error) {
	return ParseAutomationOdometer(normalizeWatchNumberInput(raw))
}

func normalizeWatchNumberInput(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	normalized := NormalizeRussianNumbers(trimmed)
	return stripSpaces(normalized)
}

func stripSpaces(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		if !unicode.IsSpace(r) {
			b.WriteRune(r)
		}
	}
	return b.String()
}

type ruNumKind int

const (
	ruNumNone ruNumKind = iota
	ruNumZero
	ruNumUnit
	ruNumTeen
	ruNumTen
	ruNumHundred
	ruNumThousand
	ruNumOneHalf
)

type ruNumWord struct {
	kind  ruNumKind
	value int64
}

var russianNumberWords = map[string]ruNumWord{
	"ноль":         {ruNumZero, 0},
	"нуль":         {ruNumZero, 0},
	"один":         {ruNumUnit, 1},
	"одна":         {ruNumUnit, 1},
	"одно":         {ruNumUnit, 1},
	"одну":         {ruNumUnit, 1},
	"два":          {ruNumUnit, 2},
	"две":          {ruNumUnit, 2},
	"три":          {ruNumUnit, 3},
	"четыре":       {ruNumUnit, 4},
	"пять":         {ruNumUnit, 5},
	"шесть":        {ruNumUnit, 6},
	"семь":         {ruNumUnit, 7},
	"восемь":       {ruNumUnit, 8},
	"девять":       {ruNumUnit, 9},
	"десять":       {ruNumTeen, 10},
	"одиннадцать":  {ruNumTeen, 11},
	"двенадцать":   {ruNumTeen, 12},
	"тринадцать":   {ruNumTeen, 13},
	"четырнадцать": {ruNumTeen, 14},
	"пятнадцать":   {ruNumTeen, 15},
	"шестнадцать":  {ruNumTeen, 16},
	"семнадцать":   {ruNumTeen, 17},
	"восемнадцать": {ruNumTeen, 18},
	"девятнадцать": {ruNumTeen, 19},
	"двадцать":     {ruNumTen, 20},
	"тридцать":     {ruNumTen, 30},
	"сорок":        {ruNumTen, 40},
	"пятьдесят":    {ruNumTen, 50},
	"шестьдесят":   {ruNumTen, 60},
	"семьдесят":    {ruNumTen, 70},
	"восемьдесят":  {ruNumTen, 80},
	"девяносто":    {ruNumTen, 90},
	"сто":          {ruNumHundred, 100},
	"двести":       {ruNumHundred, 200},
	"триста":       {ruNumHundred, 300},
	"четыреста":    {ruNumHundred, 400},
	"пятьсот":      {ruNumHundred, 500},
	"шестьсот":     {ruNumHundred, 600},
	"семьсот":      {ruNumHundred, 700},
	"восемьсот":    {ruNumHundred, 800},
	"девятьсот":    {ruNumHundred, 900},
	"тысяча":       {ruNumThousand, 1000},
	"тысячи":       {ruNumThousand, 1000},
	"тысяч":        {ruNumThousand, 1000},
	"тыс":          {ruNumThousand, 1000},
	"полтора":      {ruNumOneHalf, 0},
	"полторы":      {ruNumOneHalf, 0},
}

type wordSpan struct {
	ws    string
	raw   string
	lead  string
	core  string
	trail string
	lower string
}

// NormalizeRussianNumbers replaces Russian cardinal number words in text with
// digits while preserving surrounding whitespace and punctuation.
func NormalizeRussianNumbers(text string) string {
	spans, tailWS := scanWordSpans(text)
	if len(spans) == 0 {
		return text
	}
	var out strings.Builder
	out.Grow(len(text))
	for i := 0; i < len(spans); {
		replacement, consumed, ok := consumeRussianNumber(spans, i)
		if !ok {
			out.WriteString(spans[i].ws)
			out.WriteString(spans[i].raw)
			i++
			continue
		}
		last := spans[i+consumed-1]
		out.WriteString(spans[i].ws)
		out.WriteString(spans[i].lead)
		out.WriteString(replacement)
		out.WriteString(last.trail)
		i += consumed
	}
	out.WriteString(tailWS)
	return out.String()
}

func scanWordSpans(text string) ([]wordSpan, string) {
	var spans []wordSpan
	i := 0
	for i < len(text) {
		wsStart := i
		for i < len(text) {
			r, size := utf8.DecodeRuneInString(text[i:])
			if !unicode.IsSpace(r) {
				break
			}
			i += size
		}
		ws := text[wsStart:i]
		if i >= len(text) {
			return spans, ws
		}
		tokStart := i
		for i < len(text) {
			r, size := utf8.DecodeRuneInString(text[i:])
			if unicode.IsSpace(r) {
				break
			}
			i += size
		}
		raw := text[tokStart:i]
		lead, core, trail := splitPunct(raw)
		lower := strings.ToLower(strings.ReplaceAll(core, "ё", "е"))
		spans = append(spans, wordSpan{
			ws: ws, raw: raw, lead: lead, core: core, trail: trail, lower: lower,
		})
	}
	return spans, ""
}

func splitPunct(raw string) (lead, core, trail string) {
	start := 0
	for start < len(raw) {
		r, size := utf8.DecodeRuneInString(raw[start:])
		if !isBoundaryPunct(r) {
			break
		}
		start += size
	}
	end := len(raw)
	for end > start {
		r, size := utf8.DecodeLastRuneInString(raw[:end])
		if !isBoundaryPunct(r) {
			break
		}
		end -= size
	}
	return raw[:start], raw[start:end], raw[end:]
}

func isBoundaryPunct(r rune) bool {
	return strings.ContainsRune(",.;:!?()\"'«»[]", r)
}

func lookupRussianNumberWord(sp wordSpan) (ruNumWord, bool) {
	if sp.core == "" || sp.core == "СТО" {
		return ruNumWord{}, false
	}
	w, ok := russianNumberWords[sp.lower]
	return w, ok
}

func parsePositiveDigits(s string) (int64, bool) {
	if s == "" || len(s) > 6 {
		return 0, false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return 0, false
		}
	}
	v, err := strconv.ParseInt(s, 10, 64)
	return v, err == nil && v > 0
}

func consumeRussianNumber(spans []wordSpan, start int) (string, int, bool) {
	first := spans[start]
	if first.core == "" {
		return "", 0, false
	}

	// Digit prefix only participates when followed by a Russian multiplier ("2 тысячи", "42 с половиной").
	if n, isDigits := parsePositiveDigits(first.core); isDigits {
		if first.trail != "" || start+1 >= len(spans) || spans[start+1].lead != "" {
			return "", 0, false
		}
		if w, ok := lookupRussianNumberWord(spans[start+1]); ok && w.kind == ruNumThousand && n < 1000 {
			total := n * 1000
			consumed := 2
			if spans[start+1].trail == "" {
				if tail, used, ok := consumeUnderThousand(spans, start+2); ok {
					total += tail
					consumed += used
				} else if start+2 < len(spans) && spans[start+2].lead == "" {
					if d, ok := parsePositiveDigits(spans[start+2].core); ok && d < 1000 {
						total += d
						consumed++
					}
				}
			}
			return strconv.FormatInt(total, 10), consumed, true
		}
		if halfUsed := consumeHalf(spans, start+1); halfUsed > 0 {
			return fmt.Sprintf("%d,5", n), 1 + halfUsed, true
		}
		return "", 0, false
	}

	w0, ok := lookupRussianNumberWord(first)
	if !ok {
		return "", 0, false
	}
	if w0.kind == ruNumZero {
		return "0", 1, true
	}
	if w0.kind == ruNumOneHalf {
		if first.trail == "" && start+1 < len(spans) && spans[start+1].lead == "" {
			if w1, ok := lookupRussianNumberWord(spans[start+1]); ok && w1.kind == ruNumThousand {
				return "1500", 2, true
			}
		}
		return "1,5", 1, true
	}

	var total int64
	var consumed int
	if w0.kind == ruNumThousand {
		total = 1000
		consumed = 1
		if first.trail == "" {
			if tail, used, ok := consumeUnderThousand(spans, start+1); ok {
				total += tail
				consumed += used
			}
		}
	} else {
		group, used, ok := consumeUnderThousand(spans, start)
		if !ok {
			return "", 0, false
		}
		total = group
		consumed = used
		lastIdx := start + consumed - 1
		if spans[lastIdx].trail == "" && start+consumed < len(spans) && spans[start+consumed].lead == "" {
			if next, ok := lookupRussianNumberWord(spans[start+consumed]); ok && next.kind == ruNumThousand {
				total = group * 1000
				consumed++
				if spans[start+consumed-1].trail == "" {
					if tail, tailUsed, ok := consumeUnderThousand(spans, start+consumed); ok {
						total += tail
						consumed += tailUsed
					} else if start+consumed < len(spans) && spans[start+consumed].lead == "" {
						if d, ok := parsePositiveDigits(spans[start+consumed].core); ok && d < 1000 {
							total += d
							consumed++
						}
					}
				}
			}
		}
	}

	if spans[start+consumed-1].trail == "" {
		if halfUsed := consumeHalf(spans, start+consumed); halfUsed > 0 {
			return fmt.Sprintf("%d,5", total), consumed + halfUsed, true
		}
	}
	return strconv.FormatInt(total, 10), consumed, true
}

func consumeUnderThousand(spans []wordSpan, start int) (int64, int, bool) {
	if start >= len(spans) {
		return 0, 0, false
	}
	var sum int64
	consumed := 0
	maxRank := 4 // 3=hundred, 2=ten, 1=teen/unit
	for idx := start; idx < len(spans); idx++ {
		if idx > start && (spans[idx-1].trail != "" || spans[idx].lead != "") {
			break
		}
		w, ok := lookupRussianNumberWord(spans[idx])
		if !ok {
			break
		}
		var rank int
		switch w.kind {
		case ruNumHundred:
			rank = 3
		case ruNumTen:
			rank = 2
		case ruNumTeen:
			rank = 1
		case ruNumUnit:
			rank = 1
		default:
			return sum, consumed, consumed > 0
		}
		if rank >= maxRank {
			break
		}
		sum += w.value
		consumed++
		if w.kind == ruNumTeen || w.kind == ruNumUnit {
			maxRank = 0
		} else {
			maxRank = rank
		}
	}
	return sum, consumed, consumed > 0
}

func consumeHalf(spans []wordSpan, start int) int {
	if start+1 >= len(spans) {
		return 0
	}
	if spans[start].lead != "" || spans[start].trail != "" || spans[start+1].lead != "" {
		return 0
	}
	if spans[start].lower == "с" && spans[start+1].lower == "половиной" {
		return 2
	}
	return 0
}
