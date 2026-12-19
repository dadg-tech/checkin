package intake

import (
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"checkin/server/internal/domain"
)

type WatchParsed struct {
	Kind   domain.WatchKind
	Date   string
	Fields []domain.WatchField
}

func ParseWatchText(raw string, now time.Time) WatchParsed {
	text := strings.TrimSpace(raw)
	today := now.Format(time.DateOnly)

	if note, ok := trimWatchPrefix(text, "симптом"); ok {
		return WatchParsed{
			Kind:   domain.WatchSymptom,
			Date:   today,
			Fields: domain.WatchFieldsForSymptom(note),
		}
	}

	normalized := domain.NormalizeRussianNumbers(text)
	lowerRaw := strings.ToLower(strings.ReplaceAll(text, "ё", "е"))
	parsed := ParseLocal(normalized, domain.Voice, now)
	date := parsed.Date
	if date == "" || domain.ValidateDate("date", date) != nil || date > today {
		date = today
	}

	category := parsed.Category
	if !category.Valid() {
		category = otherWatchCategory(lowerRaw)
	}
	tank := detectWatchTank(lowerRaw)
	_, startsOdometer := trimWatchPrefix(text, "пробег", "одометр")
	_, startsExpense := trimWatchPrefix(text, "расход")

	if parsed.Amount == 0 && parsed.LitersML == nil && tank == "" &&
		!startsOdometer && !startsExpense && category != domain.Fuel &&
		hasSymptomIndicator(lowerRaw) {
		return WatchParsed{
			Kind:   domain.WatchSymptom,
			Date:   today,
			Fields: domain.WatchFieldsForSymptom(text),
		}
	}

	isExpense := category.Valid() || parsed.Amount > 0 || startsExpense
	switch {
	case category == domain.Fuel || parsed.LitersML != nil || tank != "":
		return WatchParsed{
			Kind:   domain.WatchFuel,
			Date:   date,
			Fields: domain.WatchFieldsForFuel(parsed.Amount, parsed.LitersML, parsed.OdometerKm, tank),
		}
	case startsOdometer || parsed.OdometerKm != nil && !isExpense:
		return WatchParsed{
			Kind:   domain.WatchOdometer,
			Date:   date,
			Fields: domain.WatchFieldsForOdometer(parsed.OdometerKm),
		}
	case isExpense:
		return WatchParsed{
			Kind:   domain.WatchExpense,
			Date:   date,
			Fields: domain.WatchFieldsForExpense(category, parsed.Amount),
		}
	default:
		return WatchParsed{
			Kind:   domain.WatchSymptom,
			Date:   today,
			Fields: domain.WatchFieldsForSymptom(text),
		}
	}
}

func trimWatchPrefix(text string, prefixes ...string) (string, bool) {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return "", false
	}
	lower := strings.ToLower(strings.ReplaceAll(trimmed, "ё", "е"))
	runes := []rune(trimmed)
	for _, prefix := range prefixes {
		if !strings.HasPrefix(lower, prefix) {
			continue
		}
		plen := utf8.RuneCountInString(prefix)
		if plen > len(runes) {
			continue
		}
		restRunes := runes[plen:]
		if len(restRunes) == 0 {
			return "", true
		}
		if unicode.IsLetter(restRunes[0]) || unicode.IsDigit(restRunes[0]) {
			continue
		}
		rest := strings.TrimLeft(string(restRunes), " \t\n\r:-—.,")
		return strings.TrimSpace(rest), true
	}
	return "", false
}

func detectWatchTank(lower string) string {
	if containsAny(lower,
		"not full", "partial tank", "partially full", "не полный", "неполный", "не до полного", "неполная",
		"частичная", "частично", "частичную", "частичный",
		"долил", "долила", "долив", "доливка",
	) {
		return domain.WatchTankPartial
	}
	if containsAny(lower,
		"full tank", "tank full", "полный бак", "полного бака", "полным баком", "бак полный",
		"до полного", "до отсечки", "под завязку",
	) {
		return domain.WatchTankFull
	}
	return ""
}

func otherWatchCategory(lower string) domain.Category {
	for _, tok := range strings.Fields(lower) {
		switch strings.Trim(tok, ",.;:!?()\"'«»") {
		case "другое", "прочее":
			return domain.Other
		}
	}
	return ""
}

func hasSymptomIndicator(lower string) bool {
	return containsAny(lower,
		"стучит", "стук", "свист", "скрип", "гул", "гудит",
		"вибрац", "вибрир", "троит", "пинает", "дергает",
		"шум", "дымит", "пахнет", "течет", "капает",
		"горит чек", "чек горит", "ошибка", "не заводится",
		"тянет в", "бьет", "греется", "люфт", "хруст",
	)
}
