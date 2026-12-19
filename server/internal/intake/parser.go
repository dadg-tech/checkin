package intake

import (
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"checkin/server/internal/domain"
	"checkin/server/internal/receipts"
)

var (
	dateISO_RE        = regexp.MustCompile(`\b\d{4}-\d{2}-\d{2}\b`)
	dateRU_RE         = regexp.MustCompile(`\b\d{2}\.\d{2}\.\d{4}\b`)
	liters_RE         = regexp.MustCompile(`(?i)(?:^|[^\p{L}\p{N}])(\d+(?:[.,]\d{1,3})?)\s*(?:литр(?:а|ов)?|л|liters?|litres?|l)(?:$|[^\p{L}])`)
	odometerLabel_RE  = regexp.MustCompile(`(?i)(?:пробег|одометр|\bodometer\b|\bmileage\b)\s*[:\-]?\s*(\d{1,3}(?:[\s\x{00A0}\x{202F}]\d{3})+|\d+)(?:\s*(?:км|km))?`)
	odometerKM_RE     = regexp.MustCompile(`(?i)(?:^|[^\p{L}\p{N}])(\d{1,3}(?:[\s\x{00A0}\x{202F}]\d{3})+|\d{1,7})\s*(?:км|km|kilometers?|kilometres?)(?:$|[^\p{L}])`)
	explicitRub_RE    = regexp.MustCompile(`(?i)(?:^|[^\p{L}\p{N}])` + domain.RublesPattern + `\s*(?:₽|руб(?:лей|ля|\.)?|р\.?)(?:$|[^\p{L}])`)
	prepositionRub_RE = regexp.MustCompile(`(?i)(?:^|\s)(?:на|за)\s+` + domain.RublesPattern + `(?:$|[^\p{L}])`)
	bareNumber_RE     = regexp.MustCompile(`(?:^|[^\p{L}\p{N}])` + domain.RublesPattern + `(?:$|[^\p{L}])`)
	trailingMoney_RE  = regexp.MustCompile(`(?i)(?:^|\s)` + domain.RublesPattern + `\s*(?:₽|руб(?:лей|ля|\.)?|р\.?)?\s*$`)
	leadingBullet_RE  = regexp.MustCompile(`^[\s•*#>\-]*(?:\d+[.)]\s*)?`)
	quantityTail_RE   = regexp.MustCompile(`(?i)\s+\d+(?:[.,]\d+)?\s*(?:шт\.?|л\.?|литр\p{L}*|ч\.?|час\p{L}*|н/?ч)\s*$`)
	space_RE          = regexp.MustCompile(`\s+`)
)

func FromReceipt(receipt receipts.Draft, source domain.EntrySource, now time.Time) domain.IntakeData {
	if receipt.Source == domain.QR {
		source = domain.QR
	}
	data := domain.IntakeData{
		Source: source, Date: now.Format(time.DateOnly),
		Category: receipt.Category, LitersML: receipt.LitersML, Comment: receipt.Comment,
		ReceiptItems: receipt.Items, ReceiptNeedsReview: receipt.NeedsReview,
	}
	if receipt.AmountKopecks != nil {
		data.Amount = *receipt.AmountKopecks
	}
	if receipt.Date != nil {
		data.Date = *receipt.Date
	}
	return data
}

func ParseLocal(text string, source domain.EntrySource, now time.Time) domain.IntakeData {
	text = strings.TrimSpace(strings.ReplaceAll(text, "\r\n", "\n"))
	receipt := receipts.ExtractText(text, now)
	data := FromReceipt(receipt, source, now)
	if text == "" {
		return data
	}
	data.Transcript = text
	if receipt.Rejected {
		return data
	}
	if receipt.Date == nil {
		if relative := relativeDate(text, now); relative != "" {
			data.Date = relative
		}
	}
	work := text
	if loc := dateISO_RE.FindStringIndex(work); loc != nil {
		work = work[:loc[0]] + " " + work[loc[1]:]
	}
	if loc := dateRU_RE.FindStringIndex(work); loc != nil {
		work = work[:loc[0]] + " " + work[loc[1]:]
	}
	if match := liters_RE.FindStringSubmatchIndex(work); match != nil && !data.IsItemizedReceipt() {
		if ml, ok := parseMilliliters(work[match[2]:match[3]]); ok {
			if data.LitersML == nil {
				data.LitersML = &ml
			}
			work = work[:match[0]] + " " + work[match[1]:]
		}
	}
	if match := odometerLabel_RE.FindStringSubmatchIndex(work); match != nil {
		if km, err := strconv.ParseInt(removeNumericSpaces(work[match[2]:match[3]]), 10, 64); err == nil && km > 0 && km <= 9999999 {
			data.OdometerKm = &km
			work = work[:match[0]] + " " + work[match[1]:]
		}
	} else if match := odometerKM_RE.FindStringSubmatchIndex(work); match != nil && (!data.IsItemizedReceipt() || source != domain.Photo) {
		if km, err := strconv.ParseInt(removeNumericSpaces(work[match[2]:match[3]]), 10, 64); err == nil && km > 0 && km <= 9999999 {
			data.OdometerKm = &km
			work = work[:match[0]] + " " + work[match[1]:]
		}
	}
	if data.IsItemizedReceipt() {
		if (source == domain.Manual || source == domain.Voice) && receipt.AmountKopecks == nil &&
			!hasDocumentTotal(text) && len(receipt.Items) < receipts.MaxReceiptItems {
			// An explicit list sent in chat need not include a printed total.
			for _, item := range receipt.Items {
				data.Amount += item.Amount
			}
		}
		return data
	}
	if data.Amount == 0 {
		for _, re := range []*regexp.Regexp{explicitRub_RE, prepositionRub_RE} {
			if match := re.FindStringSubmatchIndex(work); match != nil {
				if amount, err := domain.ParseRublesToKopecks(work[match[2]:match[3]]); err == nil {
					data.Amount = amount
					work = work[:match[0]] + " " + work[match[1]:]
					break
				}
			}
		}
	}

	lower := strings.ToLower(strings.ReplaceAll(text, "ё", "е"))
	bankReceipt := receipt.Kind == receipts.DocumentBankReceipt
	data.IsWorkOrder = !bankReceipt && containsAny(lower, "заказ-наряд", "заказ наряд", "автосервис", "сто ", "ремонт", "работы", "запчасти", "техобслуживание")
	if data.Category == "" {
		data.Category = detectCategory(lower, data.LitersML != nil)
	}
	if !bankReceipt && (data.Category == domain.Service || data.IsWorkOrder) {
		data.Works, data.Parts = extractItems(text)
	}
	if sum := itemAmountSum(data.Works, data.Parts); sum > 0 && (data.Amount == 0 || !hasDocumentTotal(text)) {
		data.Amount = sum
	}
	if data.Amount == 0 && !strings.Contains(text, "\n") {
		cleaned := explicitRub_RE.ReplaceAllString(work, " ")
		cleaned = prepositionRub_RE.ReplaceAllString(cleaned, " ")
		if match := bareNumber_RE.FindStringSubmatchIndex(cleaned); match != nil {
			if amount, err := domain.ParseRublesToKopecks(cleaned[match[2]:match[3]]); err == nil {
				data.Amount = amount
			}
		}
	}
	if data.Comment == "" {
		data.Comment = capText(strings.TrimSpace(work), 500)
	}
	return data
}

var englishCategories = []struct {
	pattern  *regexp.Regexp
	category domain.Category
}{
	{regexp.MustCompile(`\b(?:fuel|gas|gasoline|diesel|petrol|refuel(?:ed|led)?|fill[- ]?up)\b`), domain.Fuel},
	{regexp.MustCompile(`\b(?:wash|carwash|detailing)\b`), domain.Wash},
	{regexp.MustCompile(`\b(?:parking|tolls?)\b`), domain.Parking},
	{regexp.MustCompile(`\binsurance\b`), domain.Insurance},
	{regexp.MustCompile(`\b(?:tires?|tyres?)\b`), domain.TireExpense},
	{regexp.MustCompile(`\b(?:service|repairs?|oil change|maintenance|brakes?|filters?)\b`), domain.Service},
}

func detectCategory(lower string, hasLiters bool) domain.Category {
	switch {
	case containsAny(lower, "бензин", "заправ", "топлив", "азс", "дизель", "аи-", "аи 9", "залил", "залила") || hasLiters:
		return domain.Fuel
	case containsAny(lower, "мойка", "автомойк", "помыл", "химчистк", "детейлинг"):
		return domain.Wash
	case containsAny(lower, "парковк", "паркинг", "стоянк", "платная дорога", "транспондер"):
		return domain.Parking
	case containsAny(lower, "осаго", "каско", "страхов", "техосмотр", "транспортный налог"):
		return domain.Insurance
	case containsAny(lower, "сервис", "ремонт", "замен", "масло", "фильтр", "колодк", "свеч", "шиномонтаж", "диагност", "запчаст", "техобслуж"):
		return domain.Service
	default:
		for _, rule := range englishCategories {
			if rule.pattern.MatchString(lower) {
				return rule.category
			}
		}
		return ""
	}
}

func extractItems(text string) ([]domain.IntakeWorkItem, []domain.IntakePartItem) {
	var works []domain.IntakeWorkItem
	var parts []domain.IntakePartItem
	section := ""
	lines := strings.Split(text, "\n")
	if len(lines) == 1 {
		lines = strings.FieldsFunc(text, func(r rune) bool { return r == ';' })
	}
	for _, raw := range lines {
		line := strings.TrimSpace(raw)
		if line == "" {
			continue
		}
		lower := strings.ToLower(strings.Trim(line, " :"))
		switch {
		case strings.HasPrefix(lower, "работы") || strings.HasPrefix(lower, "услуги"):
			section = "work"
			colon := strings.Index(line, ":")
			if colon < 0 {
				continue
			}
			line = strings.TrimSpace(line[colon+1:])
			if line == "" {
				continue
			}
		case strings.HasPrefix(lower, "запчасти") || strings.HasPrefix(lower, "материалы") || strings.HasPrefix(lower, "детали"):
			section = "part"
			colon := strings.Index(line, ":")
			if colon < 0 {
				continue
			}
			line = strings.TrimSpace(line[colon+1:])
			if line == "" {
				continue
			}
		}
		line = odometerLabel_RE.ReplaceAllString(line, " ")
		line = odometerKM_RE.ReplaceAllString(line, " ")
		line = liters_RE.ReplaceAllString(line, " ")
		line = dateISO_RE.ReplaceAllString(line, " ")
		line = dateRU_RE.ReplaceAllString(line, " ")
		line = strings.TrimRight(line, " \t,;")
		if isSummaryOrMetadata(line) {
			continue
		}
		var amount *domain.Kopecks
		if match := trailingMoney_RE.FindStringSubmatchIndex(line); match != nil {
			candidate := line[match[2]:match[3]]
			if parsed, err := domain.ParseRublesToKopecks(candidate); err == nil && parsed >= 10000 {
				amount = &parsed
				line = strings.TrimSpace(line[:match[0]])
			}
		}
		line = strings.TrimSpace(quantityTail_RE.ReplaceAllString(line, ""))
		line = strings.TrimSpace(leadingBullet_RE.ReplaceAllString(line, ""))
		line = strings.Trim(space_RE.ReplaceAllString(line, " "), " \t,.;-")
		line = strings.TrimSpace(strings.TrimSuffix(strings.TrimSuffix(line, " на"), " за"))
		if line == "" || utf8.RuneCountInString(line) > 120 {
			continue
		}
		lower = strings.ToLower(line)
		isPart := section == "part" || (isPartDescription(lower) && !isWorkDescription(lower))
		isWork := section == "work" || isWorkDescription(lower)
		switch {
		case isPart:
			parts = append(parts, domain.IntakePartItem{Name: line, Amount: amount})
		case isWork:
			works = append(works, domain.IntakeWorkItem{Title: line, Amount: amount})
		case amount != nil && section == "":
			parts = append(parts, domain.IntakePartItem{Name: line, Amount: amount})
		}
	}
	return works, parts
}

func relativeDate(text string, now time.Time) string {
	today := now.Format(time.DateOnly)
	yesterday := ""
	for _, field := range strings.Fields(strings.ToLower(strings.ReplaceAll(text, "ё", "е"))) {
		switch strings.Trim(field, ".,;:") {
		case "сегодня", "today":
			return today
		case "позавчера":
			return domain.AddCalendarDays(today, -2)
		case "вчера", "yesterday":
			yesterday = domain.AddCalendarDays(today, -1)
		}
	}
	return yesterday
}

func itemAmountSum(works []domain.IntakeWorkItem, parts []domain.IntakePartItem) domain.Kopecks {
	var sum domain.Kopecks
	for _, item := range works {
		if item.Amount != nil {
			sum += *item.Amount
		}
	}
	for _, item := range parts {
		if item.Amount != nil {
			sum += *item.Amount
		}
	}
	return sum
}

func hasDocumentTotal(text string) bool {
	lower := strings.ToLower(text)
	return strings.Contains(lower, "итого") || strings.Contains(lower, "к оплате") || strings.Contains(lower, "общая сумма")
}

func isSummaryOrMetadata(line string) bool {
	lower := strings.ToLower(strings.TrimSpace(line))
	return containsAny(lower, "итого", "к оплате", "сумма чека", "общая сумма", "ндс", "пробег", "одометр", "заказ-наряд №", "заказ наряд №", "дата документа", "инн ", "кпп ", "телефон", "адрес:")
}

func isPartDescription(lower string) bool {
	return containsAny(lower, "фильтр", "масло", "колодк", "свеч", "антифриз", "тосол", "жидкост", "ремень", "щетк", "деталь", "запчаст", "артикул", "аккумулятор", "шина", "резина", "диск тормоз")
}

func isWorkDescription(lower string) bool {
	return containsAny(lower, "замен", "смена", "работа", "услуга", "установ", "ремонт", "диагност", "шиномонтаж", "развал", "схожден", "техобслуж", "обслуживание", "переобу", "прошел то", "прошли то")
}

func parseMilliliters(raw string) (int64, bool) {
	raw = strings.ReplaceAll(strings.TrimSpace(raw), ",", ".")
	whole, fraction, _ := strings.Cut(raw, ".")
	value, err := strconv.ParseInt(whole, 10, 64)
	if err != nil || value <= 0 {
		return 0, false
	}
	fraction = (fraction + "000")[:3]
	frac, _ := strconv.ParseInt(fraction, 10, 64)
	return value*1000 + frac, true
}

func removeNumericSpaces(raw string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) {
			return -1
		}
		return r
	}, strings.TrimSpace(raw))
}

func containsAny(value string, needles ...string) bool {
	for _, needle := range needles {
		if strings.Contains(value, needle) {
			return true
		}
	}
	return false
}

func capText(value string, limit int) string {
	if utf8.RuneCountInString(value) <= limit {
		return value
	}
	return string([]rune(value)[:limit])
}
