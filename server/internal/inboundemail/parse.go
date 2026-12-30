package inboundemail

import (
	"errors"
	"html"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"checkin/server/internal/domain"
)

var (
	ErrNoAmount        = errors.New("email has no receipt amount")
	ErrForeignCurrency = errors.New("email uses a foreign currency")
	ErrRefund          = errors.New("email is a refund receipt")
)

const maxReceiptKopecks int64 = 100_000_000_00

const amountNumber = `(?:[0-9]{1,3}(?:[ \x{00a0}\x{202f}][0-9]{3})+|[0-9]{1,3}(?:[.,][0-9]{3})+|[0-9]+)(?:[.,][0-9]{1,2})?`

// Message is the JSON payload forwarded by the Cloudflare Email Worker.
type Message struct {
	To        string `json:"to"`
	From      string `json:"from"`
	Subject   string `json:"subject"`
	Text      string `json:"text"`
	HTML      string `json:"html"`
	MessageID string `json:"messageId"`
}

// Receipt is a short pending draft parsed from an inbound receipt email.
type Receipt struct {
	Date          string
	AmountKopecks domain.Kopecks
	Category      domain.Category
	Merchant      string
	LitersMilli   *int64
	Comment       string
	SourceLabel   string
}

var (
	foreignCurrencyPattern = regexp.MustCompile(`(?i)(?:€|\$|£|¥|₸|₾|₴|₺|₼|₣|₩|₹|\b(?:USD|EUR|GBP|CHF|CNY|JPY|TRY|KZT|BYN|UAH|AED|THB|CAD|AUD|NZD|SGD|HKD|SEK|NOK|DKK|PLN|CZK|HUF|RON|BGN|ILS|INR|KRW|BRL|MXN|ZAR|MDL|AMD|AZN|GEL|UZS|KGS|TJS|TMT|QAR|SAR|KWD|BHD|OMR|JOD|EGP)\b)`)
	foreignCurrencyWords   = regexp.MustCompile(`(?i)(?:^|[^а-яёa-z])(?:доллар[а-яё]*|евро|фунт[а-яё]*|йен[а-яё]*|юан[а-яё]*|тенге|лари|драм[а-яё]*|лир(?:а|ы|у|е|ой)?|швейцарск[а-яё]*\s+франк[а-яё]*|канадск[а-яё]*\s+доллар[а-яё]*|австралийск[а-яё]*\s+доллар[а-яё]*)(?:[^а-яёa-z]|$)`)
	refundTransactionPattern = regexp.MustCompile(`(?i)(?:^|[^а-яёa-z])(?:возврат\s+(?:прихода|средств|денег|оплаты|платежа|покупки|на\s+карту)|чек\s+возврата|операция\s+возврата|(?:признак\s+расч[её]та|тип\s+операции|вид\s+операции|операция)\s*[:\-]\s*возврат|refund(?:ed)?)(?:[^а-яёa-z]|$)`)
	refundStandaloneLine     = regexp.MustCompile(`(?im)^\s*(?:возврат|refund)\s*$`)
	returnPolicyPattern      = regexp.MustCompile(`(?i)возврат\s+товар[а-яё]*\s+(?:возможен|осуществляется|в\s+течение|допускается)`)
	isoDatePattern           = regexp.MustCompile(`(\d{4})-(\d{2})-(\d{2})`)
	ruDatePattern            = regexp.MustCompile(`\b(\d{1,2})[./](\d{1,2})[./](\d{4})\b`)
	namedDatePattern         = regexp.MustCompile(`(?i)\b(\d{1,2})\s+(января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)\s+(\d{4})\b`)
	amountLabelPattern       = regexp.MustCompile(`(?i)(?:итого(?:\s+к\s+оплате)?|итог(?:овая\s+сумма)?|к\s+оплате|сумма\s+(?:чека|покупки|заказа|оплаты|платежа)|полная\s+сумма|оплачено|оплата(?:\s+успешна)?|всего|сумма)(?:\s*:\s*([-−]\s*)?|\s+-\s+|\s+([-−])|\s+)([0-9][0-9\s\x{00a0}\x{202f}.,]*)`)
	// Spaces join digits only as thousands groups. Other numbers on the line stay separate.
	leadingAmountPattern  = regexp.MustCompile(`^(` + amountNumber + `)(?:$|[^0-9.,]|[.,](?:$|[^0-9]))`)
	rubleAmountPattern = regexp.MustCompile(`(?i)(?:^|[^0-9]:|[\s(=\[])([-−]\s*)?(` + amountNumber + `)\s*(?:₽|руб(?:\.|лей|ля|ль)?)(?:[^а-яё]|$)`)
	litersLabelPattern     = regexp.MustCompile(`(?i)(?:объ[её]м(?:\s+топлива)?|количество|отпущено|литры)\s*[:\-]?\s*([0-9]+(?:[.,][0-9]{1,3})?)\s*(?:л\.?|литр[а-яё]*|l)(?:[^a-zа-яё]|$)`)
	litersValuePattern     = regexp.MustCompile(`(?i)(?:^|[^a-zа-яё0-9])([0-9]{1,3}(?:[.,][0-9]{1,3})?)\s*(?:л\.?|литр(?:а|ов)?|l)(?:[^a-zа-яё]|$)`)
	fuelBrandPattern       = regexp.MustCompile(`(?i)(?:АИ[-\s]?(?:80|92|95|98|100)|ДТ|дизел[а-яё]*|солярк[а-яё]*|пропан|метан|СУГ)`)
	merchantLabelPattern   = regexp.MustCompile(`(?im)(?:продавец|мерчант|магазин|получатель|азс|станция|организация)(?:\s*[:\-]\s*|\s+)([^\r\n]{2,120})`)
	merchantCompanyPattern = regexp.MustCompile(`(?im)(?:ООО|ОАО|ЗАО|ПАО|АО|ИП|НКО)\s+[^\r\n,;]{2,70}`)
	genericSubjectPattern  = regexp.MustCompile(`(?i)^(?:кассовый\s+)?чек(?:\s+№.*)?$`)
	gmailCodePattern       = regexp.MustCompile(`(?i)(?:confirmation\s+code|verification\s+code|код\s+подтверждения|код\s+верификации)\s*[:\-]?\s*([A-Za-z0-9-]{4,64})`)
	gmailForwardingHint    = regexp.MustCompile(`(?i)(?:forwarding\s+confirmation|confirm\s+forwarding|подтвержд[а-яё]*\s+пересылк|пересылк[а-яё]*\s+писем)`)
	scriptPattern          = regexp.MustCompile(`(?is)<script[^>]*>.*?</script>`)
	stylePattern           = regexp.MustCompile(`(?is)<style[^>]*>.*?</style>`)
	blockTagPattern        = regexp.MustCompile(`(?i)</?(?:br|p|div|tr|li|h[1-6]|table)[^>]*>`)
	tagPattern             = regexp.MustCompile(`<[^>]+>`)
)

var namedMonths = map[string]time.Month{
	"января": time.January, "февраля": time.February, "марта": time.March,
	"апреля": time.April, "мая": time.May, "июня": time.June,
	"июля": time.July, "августа": time.August, "сентября": time.September,
	"октября": time.October, "ноября": time.November, "декабря": time.December,
}

// Parse extracts a receipt draft from an OFD, fuel station or auto shop email.
// The caller supplies the current calendar date for emails without a date.
func Parse(msg Message, today time.Time) (Receipt, error) {
	textBody := strings.TrimSpace(msg.Text)
	htmlBody := HTMLToText(msg.HTML)
	body := textBody
	switch {
	case body == "":
		body = htmlBody
	case htmlBody != "" && htmlBody != body:
		// Some senders put a short stub in text/plain and the real receipt in HTML.
		body += "\n" + htmlBody
	}
	subject := strings.TrimSpace(msg.Subject)
	combined := strings.TrimSpace(subject + "\n" + body)
	if isRefundEmail(subject, body) {
		return Receipt{}, ErrRefund
	}
	if foreignCurrencyPattern.MatchString(combined) || foreignCurrencyWords.MatchString(combined) {
		return Receipt{}, ErrForeignCurrency
	}
	amount, ok, negative := parseAmount(body)
	if negative {
		return Receipt{}, ErrRefund
	}
	if !ok {
		amount, ok, negative = parseAmount(subject)
		if negative {
			return Receipt{}, ErrRefund
		}
	}
	if !ok || amount <= 0 {
		return Receipt{}, ErrNoAmount
	}
	fallbackDate := today.Format(time.DateOnly)
	maxDate := today.AddDate(0, 0, 1).Format(time.DateOnly)
	date := parseDate(combined, fallbackDate, maxDate)
	source := detectSource(msg.From + "\n" + combined)
	category := detectCategory(combined, source)
	fuelBrand := ""
	if category == domain.Fuel {
		fuelBrand = strings.ToUpper(collapseSpaces(fuelBrandPattern.FindString(combined)))
	}
	var litersMilli *int64
	if category == domain.Fuel {
		litersMilli = parseLiters(combined)
	}
	merchant := detectMerchant(body, subject, msg.From, source)
	comment := buildComment(source, merchant, fuelBrand, subject)
	return Receipt{
		Date:          date,
		AmountKopecks: domain.Kopecks(amount),
		Category:      category,
		Merchant:      merchant,
		LitersMilli:   litersMilli,
		Comment:       comment,
		SourceLabel:   source,
	}, nil
}

// HTMLToText preserves line breaks and decodes entities for receipt parsing.
func HTMLToText(raw string) string {
	if strings.TrimSpace(raw) == "" {
		return ""
	}
	text := scriptPattern.ReplaceAllString(raw, "\n")
	text = stylePattern.ReplaceAllString(text, "\n")
	text = blockTagPattern.ReplaceAllString(text, "\n")
	text = tagPattern.ReplaceAllString(text, " ")
	text = html.UnescapeString(text)
	text = strings.ReplaceAll(text, "\r\n", "\n")
	text = strings.ReplaceAll(text, "\r", "\n")
	lines := strings.Split(text, "\n")
	for i, line := range lines {
		lines[i] = collapseSpaces(line)
	}
	return strings.TrimSpace(strings.Join(lines, "\n"))
}

func collapseSpaces(value string) string {
	fields := strings.Fields(value)
	return strings.Join(fields, " ")
}

func isRefundEmail(subject, body string) bool {
	if refundTransactionPattern.MatchString(subject) || refundStandaloneLine.MatchString(subject) {
		return true
	}
	for _, line := range strings.Split(body, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || returnPolicyPattern.MatchString(trimmed) {
			continue
		}
		if refundTransactionPattern.MatchString(trimmed) || refundStandaloneLine.MatchString(trimmed) {
			return true
		}
	}
	return false
}

func isAuthoritativeTotalLabel(label string) bool {
	return strings.Contains(label, "итого") ||
		strings.Contains(label, "итог") ||
		strings.Contains(label, "к оплате") ||
		strings.Contains(label, "полная") ||
		strings.Contains(label, "оплачено") ||
		strings.Contains(label, "оплата") ||
		strings.Contains(label, "всего") ||
		strings.Contains(label, "сумма чека") ||
		strings.Contains(label, "сумма покупки") ||
		strings.Contains(label, "сумма заказа") ||
		strings.Contains(label, "сумма оплаты") ||
		strings.Contains(label, "сумма платежа")
}

func parseAmount(text string) (int64, bool, bool) {
	if strings.TrimSpace(text) == "" {
		return 0, false, false
	}
	var genericFallback int64
	genericNegative := false
	for _, line := range strings.Split(text, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			continue
		}
		lower := strings.ToLower(trimmed)
		match := amountLabelPattern.FindStringSubmatch(trimmed)
		if match == nil {
			continue
		}
		label := strings.ToLower(strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(match[0]), match[3])))
		if strings.Contains(lower, "ндс") || strings.Contains(lower, "скидк") {
			if !strings.Contains(label, "итого") && !strings.Contains(label, "к оплате") && !strings.Contains(label, "полная") {
				continue
			}
		}
		value, ok := parseMoney(match[3])
		if !ok {
			continue
		}
		isNegative := match[1] != "" || match[2] != ""
		if isAuthoritativeTotalLabel(label) {
			if isNegative {
				return 0, false, true
			}
			return value, true, false
		}
		if genericFallback == 0 && !genericNegative {
			if isNegative {
				genericNegative = true
			} else {
				genericFallback = value
			}
		}
	}
	if genericNegative {
		return 0, false, true
	}
	if genericFallback > 0 {
		return genericFallback, true, false
	}
	// Fall back to a ruble-marked value, preferring the largest total-like line.
	var best int64
	sawNegative := false
	for _, line := range strings.Split(text, "\n") {
		lower := strings.ToLower(strings.TrimSpace(line))
		if lower == "" || strings.Contains(lower, "ндс") || strings.Contains(lower, "скидк") || strings.Contains(lower, "бонус") {
			continue
		}
		for _, match := range rubleAmountPattern.FindAllStringSubmatch(line, -1) {
			value, ok := parseMoney(match[2])
			if !ok {
				continue
			}
			if match[1] != "" {
				sawNegative = true
				continue
			}
			if value > best {
				best = value
			}
		}
	}
	if best == 0 && sawNegative {
		return 0, false, true
	}
	return best, best > 0, false
}

// parseMoney reads the first number and ignores anything after it.
func parseMoney(raw string) (int64, bool) {
	match := leadingAmountPattern.FindStringSubmatch(strings.TrimSpace(raw))
	if match == nil {
		return 0, false
	}
	raw = match[1]
	raw = strings.ReplaceAll(raw, "\u00a0", "")
	raw = strings.ReplaceAll(raw, "\u202f", "")
	raw = strings.ReplaceAll(raw, " ", "")
	// The final single/double separator is decimal; other separators group thousands.
	whole, fraction := raw, ""
	lastSep := strings.LastIndexAny(raw, ".,")
	if lastSep >= 0 {
		tail := raw[lastSep+1:]
		if len(tail) >= 1 && len(tail) <= 2 && strings.Trim(tail, "0123456789") == "" {
			whole, fraction = raw[:lastSep], tail
		}
	}
	whole = strings.Map(func(r rune) rune {
		if r == '.' || r == ',' {
			return -1
		}
		return r
	}, whole)
	if whole == "" || strings.Trim(whole, "0123456789") != "" || strings.Trim(fraction, "0123456789") != "" {
		return 0, false
	}
	rubles, err := strconv.ParseInt(whole, 10, 64)
	if err != nil || rubles < 0 || rubles > maxReceiptKopecks/100 {
		return 0, false
	}
	if len(fraction) == 1 {
		fraction += "0"
	}
	kopecks := int64(0)
	if fraction != "" {
		kopecks, err = strconv.ParseInt(fraction, 10, 64)
		if err != nil {
			return 0, false
		}
	}
	total := rubles*100 + kopecks
	if total <= 0 || total > maxReceiptKopecks {
		return 0, false
	}
	return total, true
}

func parseDate(text, fallback, maxDate string) string {
	valid := func(year int, month time.Month, day int) (string, bool) {
		if year < 2000 || year > 2100 {
			return "", false
		}
		parsed := time.Date(year, month, day, 12, 0, 0, 0, time.UTC)
		if parsed.Year() != year || parsed.Month() != month || parsed.Day() != day {
			return "", false
		}
		value := parsed.Format(time.DateOnly)
		if maxDate != "" && value > maxDate {
			return "", false
		}
		return value, true
	}
	for _, match := range isoDatePattern.FindAllStringSubmatch(text, -1) {
		y, _ := strconv.Atoi(match[1])
		m, _ := strconv.Atoi(match[2])
		d, _ := strconv.Atoi(match[3])
		if date, ok := valid(y, time.Month(m), d); ok {
			return date
		}
	}
	for _, match := range ruDatePattern.FindAllStringSubmatch(text, -1) {
		d, _ := strconv.Atoi(match[1])
		m, _ := strconv.Atoi(match[2])
		y, _ := strconv.Atoi(match[3])
		if date, ok := valid(y, time.Month(m), d); ok {
			return date
		}
	}
	for _, match := range namedDatePattern.FindAllStringSubmatch(text, -1) {
		d, _ := strconv.Atoi(match[1])
		month, ok := namedMonths[strings.ToLower(match[2])]
		if !ok {
			continue
		}
		y, _ := strconv.Atoi(match[3])
		if date, ok := valid(y, month, d); ok {
			return date
		}
	}
	return fallback
}

func parseLiters(text string) *int64 {
	candidates := make([]string, 0, 2)
	if match := litersLabelPattern.FindStringSubmatch(text); match != nil {
		candidates = append(candidates, match[1])
	}
	if match := litersValuePattern.FindStringSubmatch(text); match != nil {
		candidates = append(candidates, match[1])
	}
	for _, candidate := range candidates {
		normalized := strings.ReplaceAll(candidate, ",", ".")
		value, err := strconv.ParseFloat(normalized, 64)
		if err != nil || value < 0.1 || value > 1000 {
			continue
		}
		milli := int64(value*1000 + 0.5)
		if milli > 0 {
			return &milli
		}
	}
	return nil
}

func detectSource(text string) string {
	haystack := strings.ToLower(text)
	switch {
	case containsAny(haystack, "яндекс заправк", "яндекс.заправк", "yandex fuel"):
		return "Яндекс Заправки"
	case containsAny(haystack, "платформа офд"):
		return "Платформа ОФД"
	case containsAny(haystack, "такском"):
		return "Такском"
	case containsAny(haystack, "первый офд"):
		return "Первый ОФД"
	case strings.Contains(haystack, "контур") && strings.Contains(haystack, "офд"):
		return "Контур.ОФД"
	case containsAny(haystack, "яндекс офд", "яндекс.офд"):
		return "Яндекс ОФД"
	case containsAny(haystack, "автодор"):
		return "Автодор"
	case containsAny(haystack, "autodoc", "автодок"):
		return "AutoDoc"
	case containsAny(haystack, "exist", "экзист"):
		return "Exist"
	case containsAny(haystack, "офд"):
		return "ОФД"
	default:
		return "Чек по почте"
	}
}

func detectCategory(text, source string) domain.Category {
	haystack := strings.ToLower(text)
	switch {
	case source == "Яндекс Заправки" ||
		containsAny(haystack, "азс", "заправк", "топлив", "бензин", "дизел", "солярк", "аи-9", "аи 9", "аи-100", "аи 100", "лукойл", "роснефт", "газпромнефт", "татнефт"):
		return domain.Fuel
	case containsAny(haystack, "шиномонтаж", "автошин", "покрышк", "комплект шин"):
		return domain.TireExpense
	case containsAny(haystack, "парковк", "паркинг", "стоянк"):
		return domain.Parking
	case containsAny(haystack, "автомойк", "мойка", "мойки"):
		return domain.Wash
	case containsAny(haystack, "осаго", "каско", "страхов", "страховой полис"):
		return domain.Insurance
	case source == "AutoDoc" || source == "Exist" ||
		containsAny(haystack, "autodoc", "автодок", "exist", "экзист", "запчаст", "автомагаз", "автодетал", "автотовар", "emex", "емекс"):
		return domain.Service
	default:
		return domain.Other
	}
}

func detectMerchant(body, subject, from, source string) string {
	for _, text := range []string{body, subject} {
		if match := merchantLabelPattern.FindStringSubmatch(text); match != nil {
			if value := cleanMerchant(match[1]); value != "" {
				return value
			}
		}
		if match := merchantCompanyPattern.FindString(text); match != "" {
			if value := cleanMerchant(match); value != "" {
				return value
			}
		}
	}
	haystack := strings.ToLower(body + "\n" + subject + "\n" + from)
	switch {
	case containsAny(haystack, "autodoc", "автодок"):
		return "AutoDoc"
	case containsAny(haystack, "exist", "экзист"):
		return "Exist"
	case containsAny(haystack, "яндекс заправк", "яндекс.заправк", "yandex fuel"):
		return "Яндекс Заправки"
	case containsAny(haystack, "автодор"):
		return "Автодор"
	}
	switch source {
	case "Яндекс Заправки", "Платформа ОФД", "Такском", "Первый ОФД", "Контур.ОФД", "Яндекс ОФД", "Автодор", "AutoDoc", "Exist":
		return source
	}
	if display := senderDisplayName(from); display != "" {
		return cleanMerchant(display)
	}
	if subject != "" && !genericSubjectPattern.MatchString(subject) {
		return truncateRunes(cleanMerchant(subject), 80)
	}
	return source
}

func cleanMerchant(raw string) string {
	value := collapseSpaces(strings.TrimSpace(raw))
	value = strings.Trim(value, " \t.,;:-—–")
	if value == "" || strings.ContainsAny(value, "\r\n") {
		return ""
	}
	return truncateRunes(value, 80)
}

func senderDisplayName(from string) string {
	from = strings.TrimSpace(from)
	if from == "" {
		return ""
	}
	if start := strings.LastIndex(from, "<"); start > 0 {
		name := strings.Trim(strings.TrimSpace(from[:start]), `"`)
		if name != "" && !strings.Contains(name, "@") {
			return name
		}
	}
	return ""
}

func buildComment(source, merchant, fuelBrand, subject string) string {
	parts := make([]string, 0, 4)
	add := func(value string) {
		value = strings.TrimSpace(value)
		if value == "" {
			return
		}
		for _, existing := range parts {
			if strings.EqualFold(existing, value) {
				return
			}
		}
		parts = append(parts, value)
	}
	add(source)
	add(merchant)
	add(fuelBrand)
	if len(parts) == 0 && subject != "" && !genericSubjectPattern.MatchString(subject) {
		add(subject)
	}
	return truncateRunes(strings.Join(parts, " · "), 500)
}

func truncateRunes(value string, max int) string {
	if utf8.RuneCountInString(value) <= max {
		return value
	}
	runes := []rune(value)
	return strings.TrimSpace(string(runes[:max]))
}

func containsAny(haystack string, needles ...string) bool {
	for _, needle := range needles {
		if strings.Contains(haystack, needle) {
			return true
		}
	}
	return false
}

func senderEmail(raw string) string {
	value := strings.TrimSpace(raw)
	if start := strings.LastIndex(value, "<"); start >= 0 {
		if end := strings.Index(value[start:], ">"); end > 0 {
			value = value[start+1 : start+end]
		}
	}
	return strings.ToLower(strings.TrimSpace(value))
}

// ForwardingConfirmation recognizes Gmail forwarding confirmation mail and
// returns only its short confirmation code, never raw HTML.
func ForwardingConfirmation(msg Message) (string, bool) {
	from := senderEmail(msg.From)
	if from != "forwarding-noreply@google.com" && from != "mail-noreply@google.com" {
		return "", false
	}
	body := strings.TrimSpace(msg.Text)
	htmlBody := HTMLToText(msg.HTML)
	if htmlBody != "" && htmlBody != body {
		if body == "" {
			body = htmlBody
		} else {
			body += "\n" + htmlBody
		}
	}
	haystack := strings.TrimSpace(msg.Subject + "\n" + body)
	if match := gmailCodePattern.FindStringSubmatch(haystack); match != nil {
		return strings.TrimSpace(match[1]), true
	}
	if gmailForwardingHint.MatchString(haystack) {
		return "", true
	}
	return "", false
}
