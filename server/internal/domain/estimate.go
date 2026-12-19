package domain

import (
	"regexp"
	"strings"
	"unicode"
	"unicode/utf16"
)

// Estimate is a draft. Quoted is present only for a single explicit total.
type Estimate struct {
	Rows    []EstimateRow `json:"rows"`
	Total   Kopecks       `json:"totalKopecks"`
	Quoted  *Kopecks      `json:"quotedKopecks"`
	Skipped []int         `json:"skipped"`
	Warning string        `json:"warning,omitempty"`
}

type EstimateRow struct {
	quantityMilli   int64
	Line            int      `json:"line"`
	Name            string   `json:"name"`
	Amount          Kopecks  `json:"amountKopecks"`
	WithMaterials   *bool    `json:"withMaterials,omitempty"`
	Calculated      *Kopecks `json:"calculatedKopecks,omitempty"`
	InferredColumns bool     `json:"inferredColumns,omitempty"`
}

const estimateTimes = `[\s\p{Zs}]*(?:шт\.?|л\.?|ч\.?|н/?ч)?[\s\p{Zs}]*[xх×*]`

var (
	estimateComma      = regexp.MustCompile(`([\d₽]),[\s\p{Zs}]+(\p{L})`)
	estimateSeparator  = regexp.MustCompile(`\r?\n|;`)
	estimateBullet     = regexp.MustCompile(`^(?:\d{1,3}[.)]|[•*])`)
	estimateDiscount   = regexp.MustCompile(`(?i)^скидка(?:$|[\s\p{Zs}:−-])`)
	estimateTotal      = regexp.MustCompile(`^(?:(?:итого?|всего|сумма|общая стоимость|сумма заказа)(?: к оплате| с ндс| со скидкой| с учетом скидки)?|к оплате)$`)
	estimateZero       = regexp.MustCompile(`^0+(?:[.,]0{1,2})?$`)
	estimateHeader     = regexp.MustCompile(`^(?:итог\p{L}*|сумма|к оплате|всего|подытог|ндс|в т\.?\s*ч\.?|(?:предварительная )?смета|заказ(?:чик)?|пробег|дата|тел(?:ефон)?|адрес|инн|клиент|номер|vin|вин|счет|страница|оплачено|гос\.? ?номер|огрн|бик|год выпуска)(?:$|[^\p{L}])`)
	estimatePrice      = regexp.MustCompile(`(?i)(?:^|[\s\p{Zs}:=—–|])([+−-]?` + RublesPattern + `)[\s\p{Zs}]*(?:₽|руб(?:лей|ля)?\.?|р\.?|rub)?$`)
	estimateTightPrice = regexp.MustCompile(`(?i)(\d` + estimateTimes + `)(\d)`)
	estimateQuantity   = regexp.MustCompile(`(?i)(?:^|[\s\p{Zs}])([+−-]?\d+(?:[,.]\d+)?)` + estimateTimes + `$`)
	estimateArticle    = regexp.MustCompile(`(?i)(?:фильтр|арт\.|артикул|sku).*\b[a-z]{1,3}[\s\p{Zs}]+\d{3,5}[\s\p{Zs}]*x$`)
	estimatePricePair  = regexp.MustCompile(`^(\d{1,3}) (\d{3}(?:[.,]\d{1,2})?)$`)
)

// Count UTF-16 code units to apply the Mini App's text limits in both clients.
func estimateTooLong(s string, limit int) bool {
	for _, r := range s {
		limit -= utf16.RuneLen(r)
		if limit < 0 {
			return true
		}
	}
	return false
}

// ParseEstimate retains source line numbers and never folds totals into purchases.
// The same examples exercise web/src/lib/estimate.ts and this parser.
func ParseEstimate(text string) Estimate {
	result := Estimate{Rows: []EstimateRow{}, Skipped: []int{}}
	if estimateTooLong(text, 20_000) {
		result.Warning = "Вставьте до 20 000 символов за раз."
		return result
	}
	totals := 0
	text = estimateComma.ReplaceAllString(text, "$1\n$2")
	for index, raw := range estimateSeparator.Split(text, -1) {
		line := index + 1
		if strings.TrimSpace(raw) == "" {
			continue
		}
		if estimateTooLong(raw, 500) {
			result.Skipped = append(result.Skipped, line)
			continue
		}
		row, ok := parseEstimateRow(strings.TrimSpace(raw), line)
		label := estimateLabel(row.Name)
		switch {
		case !ok:
			result.Skipped = append(result.Skipped, line)
		case estimateTotal.MatchString(label):
			totals++
			if totals == 1 {
				result.Quoted = &row.Amount
			} else {
				result.Quoted = nil
			}
		case estimateHeader.MatchString(label), label == "работы", label == "запчасти", label == "материалы":
			result.Skipped = append(result.Skipped, line)
		case len(result.Rows) == 100:
			return Estimate{Rows: []EstimateRow{}, Skipped: []int{}, Warning: "Разделите смету на части до 100 позиций."}
		default:
			_, row.WithMaterials = MatchOperation(row.Name)
			result.Rows = append(result.Rows, row)
			result.Total += row.Amount
		}
	}
	if len(result.Rows) == 0 {
		result.Warning = "Укажите название и цену в рублях в каждой строке."
	} else if totals > 1 {
		result.Warning = "Несколько итогов. Оставьте одну строку «Итого» для сверки."
	}
	return result
}

// The quantity is in thousandths. Both operands are bounded before multiplication,
// so even 9999.999 × 100,000,000 ₽ fits in int64. Round only once, per line.
func estimateExtendedPrice(quantity, price string) (Kopecks, bool) {
	whole, _, _ := strings.Cut(strings.ReplaceAll(quantity, ",", "."), ".")
	if len(whole) > 4 {
		return 0, false
	}
	q, ok := positiveUnits(quantity, 3)
	unit, err := ParseRublesToKopecks(price)
	if !ok || q > 9_999_999 || err != nil || unit > MaxExpectedAmountKopecks {
		return 0, false
	}
	amount := Kopecks((q*int64(unit) + 500) / 1000)
	return amount, amount > 0 && amount <= MaxExpectedAmountKopecks
}

func estimateLabel(name string) string {
	return strings.ReplaceAll(strings.ToLower(strings.Join(strings.Fields(name), " ")), "ё", "е")
}

func parseEstimateRow(raw string, line int) (EstimateRow, bool) {
	row := EstimateRow{Line: line}
	value := strings.TrimSpace(estimateBullet.ReplaceAllString(raw, ""))
	if estimateDiscount.MatchString(value) {
		value = "Скидка " + strings.TrimLeft(value[len("Скидка"):], " :−-\t")
	}
	value = estimateTightPrice.ReplaceAllString(value, "$1 $2")
	price := estimatePrice.FindStringSubmatchIndex(value)
	if price == nil {
		return row, false
	}
	last := value[price[2]:price[3]]
	name := strings.TrimSpace(strings.TrimRight(strings.TrimSpace(value[:price[0]]), ":—–=|"))
	name = strings.TrimSuffix(name, " -")
	amount, err := ParseRublesToKopecks(last)
	if err != nil || amount > MaxExpectedAmountKopecks {
		row.Name = name
		return row, estimateZero.MatchString(last) && estimateTotal.MatchString(estimateLabel(name))
	}
	if estimateDiscount.MatchString(name) {
		row.Name, row.Amount = "Скидка", -amount
		return row, true
	}
	row.Name, row.Amount = name, amount
	if estimateArticle.MatchString(name) {
		return row, true // "HU 816 X" is a filter code.
	}

	// A separate printed total takes precedence over quantity × unit price.
	prefix := name
	unit := estimatePrice.FindStringSubmatchIndex(name)
	if unit != nil {
		prefix = strings.TrimSpace(name[:unit[0]])
	}
	match := estimateQuantity.FindStringSubmatchIndex(prefix)
	if match == nil {
		return row, strings.ContainsFunc(row.Name, unicode.IsLetter)
	}
	row.Name = strings.TrimSpace(prefix[:match[0]])
	quantity := prefix[match[2]:match[3]]
	row.quantityMilli, _ = positiveUnits(quantity, 3)
	if !strings.ContainsFunc(row.Name, unicode.IsLetter) {
		return row, false
	}
	// Keep an explicit multiplier on a catalogue label. Otherwise the price
	// of several jobs (or a number of hours) would look like one operation.
	factor := strings.TrimSpace(strings.TrimRight(prefix[match[0]:], "xXхХ×*"))
	if factor != "1" && SuggestOperation(row.Name) != "" {
		row.Name += " " + factor
	}
	if unit != nil {
		expected, ok := estimateExtendedPrice(quantity, name[unit[2]:unit[3]])
		row.Calculated = &expected
		return row, ok
	}

	// A PDF may collapse two columns ("500 950") into a grouped number.
	// Flag a plausible pair for review, leaving "1 200" as one price.
	if pair := estimatePricePair.FindStringSubmatch(last); pair != nil {
		expected, ok := estimateExtendedPrice(quantity, pair[1])
		printed, err := ParseRublesToKopecks(pair[2])
		if ok && err == nil && (expected == printed || len(pair[1]) == 3) {
			row.Amount, row.Calculated, row.InferredColumns = printed, &expected, true
			return row, true
		}
	}
	var ok bool
	row.Amount, ok = estimateExtendedPrice(quantity, last)
	return row, ok
}
