package botchat

import (
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"

	"checkin/server/internal/domain"
)

type ParsedExpense struct {
	MultipleMatches bool                 `json:"multipleMatches,omitempty"`
	ReceiptItems    []domain.ReceiptItem `json:"receiptItems,omitempty"`
	BankNotice      bool                 `json:"bankNotice,omitempty"`
	FullTank        bool                 `json:"fullTank,omitempty"`
	DuplicateID     int64                `json:"duplicateId,omitempty"`
	DirectFuel      bool                 `json:"-"`
	FuelHold        bool                 `json:"-"`
	Category        domain.Category      `json:"category,omitempty"`
	Amount          domain.Kopecks       `json:"amountKopecks,omitempty"`
	LitersML        *int64               `json:"litersMl,omitempty"`
	OdometerKm      *int64               `json:"odometerKm,omitempty"`
	Date            string               `json:"date,omitempty"`
	Place           string               `json:"place,omitempty"`
	Comment         string               `json:"comment,omitempty"`
	Queued          []ParsedExpense      `json:"queued,omitempty"`
	Source          domain.EntrySource   `json:"source,omitempty"`
	TemplateID      *int64               `json:"templateId,omitempty"`
	TemplateName    string               `json:"templateName,omitempty"`
	TemplateKey     string               `json:"templateKey,omitempty"`
	AnalyticsID     string               `json:"analyticsId,omitempty"`
	PreviewID       string               `json:"previewId,omitempty"`
	PromptMessageID int                  `json:"promptMessageId,omitempty"`
}

var (
	reISODate       = regexp.MustCompile(`\b(\d{4}-\d{2}-\d{2})\b`)
	reRUDate        = regexp.MustCompile(`\b(\d{2}\.\d{2}\.\d{4})\b`)
	reLiters        = regexp.MustCompile(`(?i)(?:^|[\s,;])(\d+(?:[.,]\d{1,3})?)\s*(?:литр(?:а|ов)?|л)(?:$|[\s,;.!?])`)
	reOdometer      = regexp.MustCompile(`(?i)(?:^|[\s,;])(\d{1,3}(?:\p{Zs}\d{3})+|\d{1,7})\s*км(?:$|[\s,;.!?])`)
	reOdometerValue = regexp.MustCompile(`(?i)^([1-9]\d{0,2}(?:\p{Zs}\d{3})+|[1-9]\d*)(?:\p{Zs}*км)?$`)
	reExplicitRub   = regexp.MustCompile(`(?i)(?:^|[\s,;])` + domain.RublesPattern + `\s*(?:₽|руб(?:лей|ля|\.)?|р\.?)(?:$|[\s,;.!?])`)
	reBareNumber    = regexp.MustCompile(`(?:^|[\s,;])` + domain.RublesPattern + `(?:$|[\s;!?]|[.,](?:\s|$))`)
	reOctaneMarker  = regexp.MustCompile(`(?i)^(?:аи[- ]?(?:92|95|98|100)|(?:92|95|98|100)(?:-?й|й))$`)
	reBareGrade     = regexp.MustCompile(`(?i)^(?:92|95|98|100)$`)
	reFuelGrade     = regexp.MustCompile(`(?i)(?:^|[\s,;])(аи[- ]?(?:92|95|98|100)|(?:92|95|98|100)(?:-?й)?)(?:$|[\s,;.!?])`)
	reFullTank      = regexp.MustCompile(`(?i)(?:^|[\s,;])(?:полный\s+бак|бак\s+полный|до\s+полного|полного\s+бака)(?:$|[\s,;.!?])`)
)

type categoryMatch struct {
	category    domain.Category
	keepComment bool
}

var categoryKeywords = map[string]categoryMatch{
	"бензин":       {domain.Fuel, false},
	"бенз":         {domain.Fuel, false},
	"топливо":      {domain.Fuel, false},
	"заправка":     {domain.Fuel, false},
	"азс":          {domain.Fuel, false},
	"дизель":       {domain.Fuel, true},
	"дт":           {domain.Fuel, true},
	"газ":          {domain.Fuel, true},
	"аи-92":        {domain.Fuel, true},
	"аи-95":        {domain.Fuel, true},
	"аи-98":        {domain.Fuel, true},
	"аи-100":       {domain.Fuel, true},
	"аи92":         {domain.Fuel, true},
	"аи95":         {domain.Fuel, true},
	"аи98":         {domain.Fuel, true},
	"аи100":        {domain.Fuel, true},
	"fuel":         {domain.Fuel, false},
	"сервис":       {domain.Service, false},
	"то":           {domain.Service, true},
	"ремонт":       {domain.Service, true},
	"масло":        {domain.Service, true},
	"фильтр":       {domain.Service, true},
	"свечи":        {domain.Service, true},
	"колодки":      {domain.Service, true},
	"шиномонтаж":   {domain.Service, true},
	"шины":         {domain.TireExpense, true},
	"резина":       {domain.TireExpense, true},
	"покрышки":     {domain.TireExpense, true},
	"tires":        {domain.TireExpense, false},
	"запчасти":     {domain.Service, true},
	"диагностика":  {domain.Service, true},
	"подвеска":     {domain.Service, true},
	"аккумулятор":  {domain.Service, true},
	"сто":          {domain.Service, false},
	"автосервис":   {domain.Service, false},
	"service":      {domain.Service, false},
	"мойка":        {domain.Wash, false},
	"автомойка":    {domain.Wash, false},
	"помыл":        {domain.Wash, false},
	"помыла":       {domain.Wash, false},
	"химчистка":    {domain.Wash, true},
	"полировка":    {domain.Wash, true},
	"детейлинг":    {domain.Wash, true},
	"wash":         {domain.Wash, false},
	"парковка":     {domain.Parking, false},
	"паркинг":      {domain.Parking, false},
	"стоянка":      {domain.Parking, false},
	"платка":       {domain.Parking, true},
	"платная":      {domain.Parking, true},
	"цкад":         {domain.Parking, true},
	"зсд":          {domain.Parking, true},
	"мсд":          {domain.Parking, true},
	"багратиона":   {domain.Parking, true},
	"автодор":      {domain.Parking, true},
	"ампп":         {domain.Parking, true},
	"м11":          {domain.Parking, true},
	"м-11":         {domain.Parking, true},
	"м12":          {domain.Parking, true},
	"м-12":         {domain.Parking, true},
	"м4":           {domain.Parking, true},
	"м-4":          {domain.Parking, true},
	"транспондер":  {domain.Parking, true},
	"parking":      {domain.Parking, false},
	"страховка":    {domain.Insurance, false},
	"осаго":        {domain.Insurance, true},
	"каско":        {domain.Insurance, true},
	"полис":        {domain.Insurance, true},
	"техосмотр":    {domain.Insurance, true},
	"налог":        {domain.Insurance, true},
	"пошлина":      {domain.Insurance, true},
	"гибдд":        {domain.Insurance, true},
	"insurance":    {domain.Insurance, false},
	"другое":       {domain.Other, false},
	"прочее":       {domain.Other, false},
	"разное":       {domain.Other, false},
	"штраф":        {domain.Other, true},
	"штрафы":       {domain.Other, true},
	"мади":         {domain.Other, true},
	"омывайка":     {domain.Other, true},
	"незамерзайка": {domain.Other, true},
	"дворники":     {domain.Other, true},
	"щётки":        {domain.Other, true},
	"щетки":        {domain.Other, true},
	"коврики":      {domain.Other, true},
	"аксессуары":   {domain.Other, true},
	"other":        {domain.Other, false},
}

func ParseOdometerReading(raw string) (int64, bool) {
	m := reOdometerValue.FindStringSubmatch(strings.TrimSpace(raw))
	if m == nil {
		return 0, false
	}
	km, err := strconv.ParseInt(removeSpaces(m[1]), 10, 64)
	if err != nil || km <= 0 || km > 9999999 {
		return 0, false
	}
	return km, true
}

func ParseQuickExpense(raw, today string) ParsedExpense {
	var parsed ParsedExpense
	work := " " + strings.TrimSpace(raw) + " "
	if strings.TrimSpace(work) == "" {
		return parsed
	}
	parsed.FullTank = reFullTank.MatchString(work)

	if m := reISODate.FindStringSubmatchIndex(work); m != nil {
		cand := work[m[2]:m[3]]
		if err := domain.ValidateDate("date", cand); err == nil {
			parsed.Date = cand
			work = work[:m[0]] + " " + work[m[1]:]
		}
	} else if m := reRUDate.FindStringSubmatchIndex(work); m != nil {
		cand := work[m[2]:m[3]]
		if t, err := time.Parse("02.01.2006", cand); err == nil && t.Year() > 0 {
			parsed.Date = t.Format(time.DateOnly)
			work = work[:m[0]] + " " + work[m[1]:]
		}
	}

	if m := reLiters.FindStringSubmatchIndex(work); m != nil {
		numStr := strings.ReplaceAll(work[m[2]:m[3]], ",", ".")
		if liters, err := strconv.ParseFloat(numStr, 64); err == nil && liters > 0 {
			ml := int64(math.Round(liters * 1000))
			if ml > 0 {
				parsed.LitersML = &ml
				work = work[:m[0]] + " " + work[m[1]:]
			}
		}
	}

	fuelish := parsed.LitersML != nil && fuelMarker(raw)
	var grades []string
	if fuelish {
		work, grades = stripFuelGrades(work)
	}

	if m := reOdometer.FindStringSubmatchIndex(work); m != nil {
		numStr := removeSpaces(work[m[2]:m[3]])
		if km, err := strconv.ParseInt(numStr, 10, 64); err == nil && km > 0 && km <= 9999999 {
			parsed.OdometerKm = &km
			work = work[:m[0]] + " " + work[m[1]:]
		}
	}

	explicitAmount := false
	if m := reExplicitRub.FindStringSubmatchIndex(work); m != nil {
		if k, err := domain.ParseRublesToKopecks(work[m[2]:m[3]]); err == nil {
			parsed.Amount = k
			explicitAmount = true
			work = work[:m[0]] + " " + work[m[1]:]
		}
	}

	spans := bareAmountSpans(work)
	switch {
	case fuelish && explicitAmount && len(spans) > 0:
		if parsed.OdometerKm == nil && len(spans) == 1 {
			if km, ok := odometerToken(work[spans[0][0]:spans[0][1]]); ok {
				parsed.OdometerKm = &km
				work = blankSpans(work, spans)
				break
			}
		}
		parsed.Amount = 0
		work = blankSpans(work, spans)
	case fuelish && !explicitAmount && parsed.OdometerKm == nil && len(spans) == 2:
		if km, ok := odometerToken(work[spans[1][0]:spans[1][1]]); ok {
			if k, err := domain.ParseRublesToKopecks(work[spans[0][0]:spans[0][1]]); err == nil {
				parsed.Amount = k
				parsed.OdometerKm = &km
				work = blankSpans(work, spans)
				break
			}
		}
		work = blankSpans(work, spans)
	case fuelish && !explicitAmount && len(spans) > 1:
		work = blankSpans(work, spans)
	case !explicitAmount:
		if m := reBareNumber.FindStringSubmatchIndex(work); m != nil {
			if k, err := domain.ParseRublesToKopecks(work[m[2]:m[3]]); err == nil {
				parsed.Amount = k
				work = work[:m[0]] + " " + work[m[1]:]
			}
		}
	}

	rawTokens := splitTokens(work)
	var commentTokens []string

	for _, tok := range rawTokens {
		lower := strings.ToLower(tok)

		if parsed.Date == "" {
			switch lower {
			case "сегодня":
				parsed.Date = today
				continue
			case "вчера":
				parsed.Date = domain.AddCalendarDays(today, -1)
				continue
			case "позавчера":
				parsed.Date = domain.AddCalendarDays(today, -2)
				continue
			}
		}

		if reOctaneMarker.MatchString(tok) {
			if parsed.Category == "" {
				parsed.Category = domain.Fuel
			}
			commentTokens = append(commentTokens, tok)
			continue
		}

		if match, ok := categoryKeywords[lower]; ok {
			if parsed.Category == "" {
				parsed.Category = match.category
				if match.keepComment {
					commentTokens = append(commentTokens, tok)
				}
				continue
			}
		}

		commentTokens = append(commentTokens, tok)
	}

	if len(grades) > 0 {
		if parsed.Category == "" {
			parsed.Category = domain.Fuel
		}
		commentTokens = append(append([]string{}, grades...), commentTokens...)
	}

	if parsed.Category == "" && parsed.LitersML != nil {
		parsed.Category = domain.Fuel
	}
	if fuelish && parsed.Category == domain.Fuel && parsed.LitersML != nil {
		if parsed.Amount > 0 {
			parsed.DirectFuel = true
		} else {
			parsed.FuelHold = true
		}
	}

	comment := strings.TrimSpace(strings.Join(commentTokens, " "))
	if runes := []rune(comment); len(runes) > 500 {
		comment = string(runes[:500])
	}
	parsed.Comment = comment

	return parsed
}

// MergeDraft combines an incomplete draft with a follow-up clarification message.
func MergeDraft(base, addition ParsedExpense) ParsedExpense {
	out := base
	if addition.Category != "" {
		out.Category = addition.Category
	}
	if addition.Amount > 0 {
		out.Amount = addition.Amount
	}
	if addition.LitersML != nil {
		out.LitersML = addition.LitersML
	}
	if addition.OdometerKm != nil {
		out.OdometerKm = addition.OdometerKm
	}
	if addition.Date != "" {
		out.Date = addition.Date
	}
	if addition.Source != "" {
		out.Source = addition.Source
	}
	if addition.Place != "" {
		out.Place = addition.Place
	}
	if addition.Comment != "" {
		if out.Comment == "" {
			out.Comment = addition.Comment
		} else if !strings.Contains(strings.ToLower(out.Comment), strings.ToLower(addition.Comment)) {
			combined := out.Comment + " " + addition.Comment
			if runes := []rune(combined); len(runes) > 500 {
				combined = string(runes[:500])
			}
			out.Comment = combined
		}
	}
	return out
}

func ApplyTemplateEdit(base, edit ParsedExpense) ParsedExpense {
	out := base
	if edit.Category != "" {
		out.Category = edit.Category
	}
	if edit.Amount > 0 {
		out.Amount = edit.Amount
	}
	if edit.LitersML != nil {
		out.LitersML = edit.LitersML
	}
	if edit.OdometerKm != nil {
		out.OdometerKm = edit.OdometerKm
	}
	if edit.Date != "" {
		out.Date = edit.Date
	}
	if edit.Place != "" {
		out.Place = edit.Place
	}
	if edit.Comment != "" {
		out.Comment = edit.Comment
	}
	if edit.Source != "" {
		out.Source = edit.Source
	}
	return out
}

func fuelMarker(raw string) bool {
	var fuel, other bool
	for _, tok := range splitTokens(raw) {
		lower := strings.ToLower(strings.ReplaceAll(tok, "ё", "е"))
		if match, ok := categoryKeywords[lower]; ok {
			if match.category == domain.Fuel {
				fuel = true
			} else {
				other = true
			}
			continue
		}
		if reOctaneMarker.MatchString(tok) || reBareGrade.MatchString(tok) {
			fuel = true
		}
	}
	return fuel && !other
}

func stripFuelGrades(work string) (string, []string) {
	var grades []string
	for {
		m := reFuelGrade.FindStringSubmatchIndex(work)
		if m == nil {
			return work, grades
		}
		grades = append(grades, work[m[2]:m[3]])
		work = work[:m[0]] + " " + work[m[1]:]
	}
}

// bareAmountSpans returns each bare ruble amount without consuming the
// separator, so "3100 84500" stays two numbers instead of one match.
func bareAmountSpans(work string) [][]int {
	var spans [][]int
	offset := 0
	for offset < len(work) {
		m := reBareNumber.FindStringSubmatchIndex(work[offset:])
		if m == nil || m[3] <= m[2] {
			break
		}
		spans = append(spans, []int{offset + m[2], offset + m[3]})
		next := offset + m[3]
		if next <= offset {
			break
		}
		offset = next
	}
	return spans
}

func odometerToken(raw string) (int64, bool) {
	if strings.ContainsAny(raw, ".,") {
		return 0, false
	}
	km, err := strconv.ParseInt(removeSpaces(raw), 10, 64)
	if err != nil || km < 1000 || km > 9999999 {
		return 0, false
	}
	return km, true
}

func blankSpans(work string, spans [][]int) string {
	b := []byte(work)
	for _, sp := range spans {
		if len(sp) < 2 {
			continue
		}
		for i := sp[0]; i < sp[1] && i < len(b); i++ {
			b[i] = ' '
		}
	}
	return string(b)
}

func removeSpaces(s string) string {
	var b strings.Builder
	for _, r := range s {
		if !unicode.IsSpace(r) && r != '\u00A0' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func splitTokens(s string) []string {
	var tokens []string
	var cur strings.Builder
	flush := func() {
		if cur.Len() > 0 {
			tok := strings.Trim(cur.String(), ",.;:!?()\"'«»")
			if tok != "" {
				tokens = append(tokens, tok)
			}
			cur.Reset()
		}
	}
	for _, r := range s {
		if unicode.IsSpace(r) || r == ',' || r == ';' {
			flush()
			continue
		}
		cur.WriteRune(r)
	}
	flush()
	return tokens
}
