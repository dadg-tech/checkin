package banknotice

import (
	"regexp"
	"strings"
	"time"

	"checkin/server/internal/domain"
)

type Kind uint8

const (
	Ordinary Kind = iota
	Statement
	Skip
	Clarify
	Purchase
)

// Notice never carries the original notification or card and account details.
type Notice struct {
	Kind     Kind
	Amount   domain.Kopecks
	Merchant string
	Category domain.Category
	Date     string
}

var (
	statement        = regexp.MustCompile(`(?i)выписк[аиу]|история операций|справка (?:о|по) (?:движении|операци)|движение (?:денежных )?средств|входящий остаток|исходящий остаток|обороты по сч[её]ту|отч[её]т по (?:карт|сч[её]ту)|реестр операций|банковские операции|account statement|bank statement`)
	statementColumns = regexp.MustCompile(`(?i)(?:^|[^\p{L}])дата операции(?:$|[^\p{L}])`)
	statementDigits  = regexp.MustCompile(`\d`)
	receiptMarker    = regexp.MustCompile(`(?i)квитанц|чек\s+по\s+операции|подтверждение\s+(?:операции|перевода|платежа)|документ\s+об\s+операции`)
	statementCols    = []string{"дата операции", "дата платежа", "сумма", "описание", "категория", "статус", "приход", "расход", "валюта"}
	card             = regexp.MustCompile(`(?i)(?:(?:\b\d{4}[ -]+)?(?:[*•●×хx][ -]*)+|(?:мастеркард|mastercard(?: world)?|maestro|visa|мир|mir|карт(?:[аыуе]|ой)|сч[её]т|black)[ .:№*•●×хx-]*)\d{4}\b`)
	bankName         = regexp.MustCompile(`(?i)(?:^|[^\p{L}])(?:сбер(?:банк|банк онлайн)?|тинькофф|т[- ‑]?банк|альфа[- ‑]?банк|sberbank|tinkoff|t[- ]?bank|alfa[- ]?bank|втб(?: онлайн)?|vtb)(?:$|[^\p{L}])`)
	balance          = regexp.MustCompile(`(?i)(?:баланс|доступн[оы]|доступный остаток|остаток|на сч[её]те|(?:кредитный )?лимит|balance|available)(?:$|[^\p{L}])`)
	operation        = regexp.MustCompile(`(?i)(?:^|[^\p{L}])(покупка|оплата|оплачено|списание|списано|списали|purchase|payment)(?:$|[^\p{L}])`)
	rejected         = regexp.MustCompile(`(?i)возврат|возвращ|отмен[аеыио]|попытк|ошибк|ожида|подтверд|подтвержд|отклон|отказ|не (?:выполнен|прош|провед|заверш|успеш|удалос|оплачен|списан|хватает)|недостаточно|неуспеш|резерв|холд|заблокир|заморо[зж]|удержан|авторизац|в обработке|пополн|зачисл|поступлен|перев[оё]д|перев[её]л|снят(?:ие|о)|комисси|к[эе]шб[эе]к|cashback|refund|declined|transfer|pending`)
	secret           = regexp.MustCompile(`(?i)никому не (?:сообщ|говор|переда)|код (?:подтверждения|для|из смс|на оплату|входа|операции)|(?:код|пароль|пин|pin|otp|code|cvc|cvv)[\s:–-]*\d{3,}|\d{3,8} *[-—–:]? *(?:ваш |твой )?(?:код|пароль|otp)|одноразовый|подтвердите (?:операцию|оплату|плат[её]ж)|не сообщайте код`)
	personal         = regexp.MustCompile(`(?i)\d{13,}|(?:\d{4}[ -]){3}\d{4}|номер карты|пароль|\bOTP\b`)
	transfer         = regexp.MustCompile(`(?i)получател|отправител|по номеру|на карту|на сч[её]т(?: |$)|p2p|физлиц|отправлен|между своими|[а-яё]{2,} [а-яё]\.(?: |$)|[а-яё]+(?:ович|евич|ична|овна|евна)(?: |$)`)
	unpriced         = regexp.MustCompile(`(?i)(?:перевод|возврат|зачисл|пополнен|снятие|отклонен|отказ в оплате|отмена покупки|баланс|доступно|лимит|остаток на сч[её]те|сбп).{0,40}\d`)
	date             = regexp.MustCompile(`\b(?:\d{2}\.\d{2}\.(?:\d{4}|\d{2})|\d{4}-\d{2}-\d{2})\b`)
	clock            = regexp.MustCompile(`\b\d{1,2}:\d{2}(?::\d{2})?\b`)
	money            = regexp.MustCompile(`(?i)` + domain.RublesPattern + ` *(?:₽|руб(?:лей|ля|ль)?|р|rub|rur)(?:$|[^\p{L}\d])`)
	signed           = regexp.MustCompile(`(?:^|\s)[+−–-] *\d`)
	merchantPrefix   = regexp.MustCompile(`(?i)^(?:(?:в|у|магазин|продавец|сумма|на сумму|на|по карте|по сбп|через сбп|сбп|карта|картой|black|tinkoff black)[ :.,-]+)+`)
	safeName         = regexp.MustCompile(`^[\p{L}][\p{L}\d &'.№/«»_-]{1,59}$`)
	unexpectedNumber = regexp.MustCompile(`\d{4}|(?:\d[ -]*){5}`)
	trailingDigit    = regexp.MustCompile(`\d$`)
	otherCurrency    = regexp.MustCompile(`(?i)\b(?:USD|EUR|CNY|GBP|KZT|BYN)\b|[$€£₸]`)
	metadata         = regexp.MustCompile(`(?i)(?:mcc|мсс) *[:=-]? *\d{4}\b`)
	invisible        = regexp.MustCompile(`\p{Cf}`)
	fiscal           = regexp.MustCompile(`(?i)кассовый чек|заказ[- ]наряд|фискальный (?:чек|признак)|(?:фн|рн ккт) *[:№]? *\d{10,}`)
	receipt          = regexp.MustCompile(`(?i)итого|ндс`)
)

func normalized(text string) string {
	return strings.Join(strings.Fields(invisible.ReplaceAllString(text, "")), " ")
}

// HasExplicitDate reports whether the notice carries its own calendar date.
func HasExplicitDate(raw string) bool {
	return date.MatchString(normalized(raw))
}

// IsStatement uses the same document headings for chat files and HTTP uploads.
// A receipt can also mention "Дата операции" and "Сумма", so a table header is
// treated as a statement only when the column names share a digit-free line or
// appear as separate header lines in a short window. Explicit single-receipt
// markers (Квитанция, Чек по операции, Подтверждение перевода) win over those
// column labels.
func IsStatement(text string) bool {
	plain := normalized(text)
	if statement.MatchString(plain) {
		return true
	}
	if receiptMarker.MatchString(plain) {
		return false
	}
	raw := strings.ReplaceAll(strings.ReplaceAll(text, "\r\n", "\n"), "\r", "\n")
	lines := strings.Split(raw, "\n")
	for i := range lines {
		columns := make(map[string]bool)
		hasDateHeader := false
		for j := i; j < len(lines) && j < i+6; j++ {
			candidate := strings.ToLower(normalized(lines[j]))
			if candidate == "" {
				continue
			}
			if statementDigits.MatchString(candidate) {
				break
			}
			if !statementColumns.MatchString(candidate) && !containsStatementColumn(candidate) {
				break
			}
			if statementColumns.MatchString(candidate) {
				hasDateHeader = true
			}
			for _, column := range statementCols {
				if strings.Contains(candidate, column) {
					columns[column] = true
				}
			}
		}
		if hasDateHeader && len(columns) >= 2 {
			return true
		}
	}
	return false
}

func containsStatementColumn(line string) bool {
	for _, column := range statementCols {
		if strings.Contains(line, column) {
			return true
		}
	}
	return false
}

// Parse identifies banking messages before any general-purpose text parser.
// Uncertain bank input must not fall through to quick entry or AI.
func Parse(raw string, now time.Time) Notice {
	text := normalized(raw)
	if IsStatement(raw) {
		return Notice{Kind: Statement}
	}
	if secret.MatchString(text) {
		return Notice{Kind: Skip}
	}
	// Fiscal receipts and work orders can also have an acquiring-bank name,
	// the last four digits of a card and long fiscal registration numbers.
	if fiscal.MatchString(text) {
		return Notice{}
	}
	if personal.MatchString(text) {
		return Notice{Kind: Skip}
	}
	hasCard := card.MatchString(text)
	hasBank := bankName.MatchString(text)
	hasMoney := money.MatchString(text)
	hasBalance := balance.MatchString(text) && (hasMoney || hasCard || hasBank)
	ops := operation.FindAllStringSubmatchIndex(text, 2)
	hasSign := signed.MatchString(text) && hasMoney
	if !hasBank && !hasBalance && receipt.MatchString(text) {
		return Notice{}
	}
	if !hasBank && !hasBalance && !hasCard && !hasSign && len(ops) == 0 && !unpriced.MatchString(text) && !(hasMoney && rejected.MatchString(text)) {
		return Notice{}
	}
	if rejected.MatchString(text) || transfer.MatchString(text) || strings.Contains(text, "+") ||
		len(ops) == 0 && strings.Contains(strings.ToLower(text), "сбп") {
		return Notice{Kind: Skip}
	}
	uncertain := Notice{Kind: Clarify}
	if len(ops) > 1 || len(ops) == 0 && !hasSign || len(text) > 1024 {
		return uncertain
	}

	if times := clock.FindAllString(text, 2); len(times) > 0 {
		if len(times) > 1 {
			return uncertain
		}
		stamp := times[0]
		layout := "15:04"
		if strings.Count(stamp, ":") == 2 {
			layout = time.TimeOnly
		}
		if _, err := time.Parse(layout, stamp); err != nil {
			return uncertain
		}
	}
	day := now.Format(time.DateOnly)
	if dates := date.FindAllString(text, 2); len(dates) > 0 {
		if len(dates) > 1 {
			return uncertain
		}
		layout := "02.01.06"
		if len(dates[0]) == 10 {
			layout = "02.01.2006"
			if strings.Contains(dates[0], "-") {
				layout = time.DateOnly
			}
		}
		d, err := time.Parse(layout, dates[0])
		if err != nil || d.Year() < 1 {
			return uncertain
		}
		day = d.Format(time.DateOnly)
	}
	if len(ops) == 1 {
		prefix := text[:ops[0][2]]
		if i := balance.FindStringIndex(prefix); i != nil {
			prefix = prefix[:i[0]]
		}
		if money.MatchString(prefix) {
			return uncertain
		}
		text = text[ops[0][3]:]
	} else {
		text = bankName.ReplaceAllString(text, " ")
	}
	if i := balance.FindStringIndex(text); i != nil {
		text = text[:i[0]]
	}
	if otherCurrency.MatchString(text) {
		return uncertain
	}
	for _, re := range []*regexp.Regexp{card, bankName, date, clock, metadata} {
		text = re.ReplaceAllString(text, " ")
	}
	text = strings.Trim(text, " ,.:\t−–-")
	text = merchantPrefix.ReplaceAllString(text, "")
	amounts := money.FindAllStringSubmatchIndex(text, 2)
	if len(amounts) != 1 {
		return uncertain
	}
	m := amounts[0]
	if m[0] > 0 && text[m[0]-1] != ' ' {
		return uncertain
	}
	number := text[m[2]:m[3]]
	amount, err := domain.ParseRublesToKopecks(number)
	if err != nil || amount <= 0 || amount > 10_000_000_000 {
		return uncertain
	}
	before := strings.Trim(text[:m[0]], " ,.:\t−–-")
	after := strings.Trim(text[m[1]:], " ,.:\t−–-")
	// A store number can look like the thousands group of a price.
	if before != "" && (after != "" || strings.Contains(number, " ") || trailingDigit.MatchString(before)) {
		return uncertain
	}
	name := merchantPrefix.ReplaceAllString(before+after, "")
	name = strings.Join(strings.Fields(name), " ")
	if !safeName.MatchString(name) || unexpectedNumber.MatchString(name) || balance.MatchString(name) || bankName.MatchString(name) {
		return uncertain
	}
	canonical, category := MatchMerchant(name)
	if canonical != "" {
		name = canonical
	}
	return Notice{Kind: Purchase, Amount: amount, Date: day, Merchant: name, Category: category}
}
