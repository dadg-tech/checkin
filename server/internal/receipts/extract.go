package receipts

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"

	"checkin/server/internal/domain"
)

const (
	// maxReceiptKopecks caps plausible car receipt/estimate totals at 100,000,000.00 RUB
	// so 10+ digit fiscal IDs or INN numbers cannot be misread as money.
	maxReceiptKopecks domain.Kopecks = 100_000_000_00
	minPlausibleYear                 = 2000
	maxFutureDays                    = 2
)

func ExtractText(text string, now time.Time) Draft {
	lines := splitNormalizedLines(text)
	profile := classifyDocument(lines)
	draft := Draft{
		Date:     extractDate(lines, now),
		Kind:     profile.kind,
		OCRText:  text,
		Category: "",
	}
	for _, line := range lines {
		if hasForeignCurrency(line) || isRefundLine(normalizeForMatch(line)) {
			draft.Rejected = true
			return draft
		}
	}
	draft.AmountKopecks = extractAmount(lines)
	if draft.AmountKopecks == nil && profile.bank {
		amount, negative := extractBankAmount(lines)
		if negative {
			draft.Rejected = true
			return draft
		}
		draft.AmountKopecks = amount
	}
	draft.Items, draft.NeedsReview = extractItems(lines, draft.AmountKopecks, profile.categories, profile.strongOFD)
	switch {
	case profile.bank:
		merchant, purpose, category := extractBankReceiptDetails(lines)
		draft.Comment = merchant
		if draft.Comment == "" {
			draft.Comment = purpose
		}
		draft.Category = category
	case profile.ofd || profile.fiscal || profile.yandex:
		draft.Comment = extractReceiptSeller(lines, profile)
		applyReceiptHints(&draft, lines, profile)
	}
	return draft
}

func splitNormalizedLines(text string) []string {
	text = strings.ReplaceAll(text, "\r\n", "\n")
	text = strings.ReplaceAll(text, "\r", "\n")
	return strings.Split(text, "\n")
}

var asciiToCyrillic = map[rune]rune{
	'a': 'а',
	'b': 'в',
	'c': 'с',
	'e': 'е',
	'h': 'н',
	'k': 'к',
	'm': 'м',
	'o': 'о',
	'p': 'р',
	't': 'т',
	'x': 'х',
	'y': 'у',
}

func normalizeForMatch(line string) string {
	lower := strings.ToLower(strings.ReplaceAll(line, "−", "-"))
	lower = strings.ReplaceAll(lower, "ё", "е")

	// Fold ASCII homoglyphs inside words that already contain at least one Cyrillic letter.
	runes := []rune(lower)
	var b strings.Builder
	b.Grow(len(lower))

	hasCyrillicLine := false
	for _, r := range runes {
		if unicode.In(r, unicode.Cyrillic) {
			hasCyrillicLine = true
			break
		}
	}

	i := 0
	for i < len(runes) {
		if !unicode.IsLetter(runes[i]) {
			b.WriteRune(runes[i])
			i++
			continue
		}
		j := i
		hasCyr := false
		for j < len(runes) && unicode.IsLetter(runes[j]) {
			if unicode.In(runes[j], unicode.Cyrillic) {
				hasCyr = true
			}
			j++
		}
		word := runes[i:j]
		if hasCyr {
			for _, r := range word {
				if mapped, ok := asciiToCyrillic[r]; ok {
					b.WriteRune(mapped)
				} else {
					b.WriteRune(r)
				}
			}
		} else if hasCyrillicLine && len(word) == 1 && (word[0] == 'k' || word[0] == 'c') {
			// Single-letter prepositions "к" ("к оплате") and "с" ("с ндс") often OCR as Latin k/c.
			b.WriteRune(asciiToCyrillic[word[0]])
		} else {
			for _, r := range word {
				b.WriteRune(r)
			}
		}
		i = j
	}
	return b.String()
}

var (
	reForeignSymbolPrefix = regexp.MustCompile(`[\$€£¥₸₴₺₾֏₹₩₪]\s*\d`)
	reForeignSymbolSuffix = regexp.MustCompile(`\d\s*[\$€£¥₸₴₺₾֏₹₩₪]`)
	reForeignCodePrefix   = regexp.MustCompile(`(?i)(?:^|[\s(=:/\-])(?:usd|eur|gbp|jpy|cny|kzt|uah|byn|chf|aed|try|gel|amd|uzs|pln|czk|cad|aud|sek|nok|dkk|rsd|bgn|ron|huf|thb|vnd|krw|inr)\s*\d`)
	reForeignCodeSuffix   = regexp.MustCompile(`(?i)\d\s*(?:usd|eur|gbp|jpy|cny|kzt|uah|byn|chf|aed|try|gel|amd|uzs|pln|czk|cad|aud|sek|nok|dkk|rsd|bgn|ron|huf|thb|vnd|krw|inr|тг\.?|тенге|грн\.?|бел\.?\s*руб\.?|долл\.?|долларов|доллара)(?:$|[\s),;:/!?\-])`)
	reForeignCurrencyDecl = regexp.MustCompile(`(?i)(?:валюта|currency)\s*[:=\-]?\s*(?:usd|eur|gbp|kzt|uah|byn|chf|aed|try|gel|cny|jpy)\b`)
)

func hasForeignCurrency(line string) bool {
	return reForeignSymbolPrefix.MatchString(line) ||
		reForeignSymbolSuffix.MatchString(line) ||
		reForeignCodePrefix.MatchString(line) ||
		reForeignCodeSuffix.MatchString(line) ||
		reForeignCurrencyDecl.MatchString(line)
}

var (
	reRefundTransaction  = regexp.MustCompile(`(?i)(?:^|[^\p{L}])(?:возврат\s+(?:прихода|расхода|покупки|средств|денег|оплаты|платежа|перевода|на\s+карту)|чек\s+возврата|операция\s+возврата|(?:признак\s+расчета|тип\s+операции|вид\s+операции|операция|статус)\s*[:=\-]\s*возврат|refund(?:ed)?)(?:$|[^\p{L}])`)
	reRefundStandalone   = regexp.MustCompile(`(?i)^\s*(?:возврат|refund)\s*$`)
	reReturnPolicyFooter = regexp.MustCompile(`(?i)возврат\s+товар[а-я]*\s+(?:возможен|осуществляется|в\s+течение|допускается)`)
)

func isRefundLine(normalized string) bool {
	trimmed := strings.TrimSpace(normalized)
	if trimmed == "" || reReturnPolicyFooter.MatchString(trimmed) {
		return false
	}
	return reRefundTransaction.MatchString(trimmed) || reRefundStandalone.MatchString(trimmed)
}

var (
	reOneCSummaryLabel = regexp.MustCompile(`^[\s*#>•\-]*всего\s+(?:наименований|позиций|товаров|работ|услуг|оказано\s+услуг)\s+\d+\s*,?\s*на\s+сумму(?:\s|$|[:=≡.\-—(])`)

	reTier1Label = regexp.MustCompile(`^[\s*#>•\-]*(?:` +
		`(?:итого|всего|сумма)\s+к\s+оплате(?:\s*\(?\s*(?:с\s+ндс|с\s+учетом\s+ндс|с\s+учетом\s+скидки|со\s+скидкой)\s*\)?)?|` +
		`к\s+оплате(?:\s*\(?\s*(?:с\s+ндс|с\s+учетом\s+ндс|с\s+учетом\s+скидки|со\s+скидкой)\s*\)?)?|` +
		`(?:итого|всего)\s+по\s+(?:заказ[\-\s]?наряду|смете|счету|чеку|документу|акту)|` +
		`(?:итого|всего)\s+(?:с\s+ндс|с\s+учетом\s+ндс|с\s+учетом\s+скидки|со\s+скидкой)|` +
		`итоговая\s+сумма|` +
		`общая\s+сумма(?:\s+(?:заказа|сметы|чека|оплаты|к\s+оплате))?|` +
		`общий\s+итог|` +
		`(?:итого|всего)\s+к\s+списанию|` +
		`итого\s+списано|` +
		`сумма\s+(?:чека|платежа|операции|оплаты|покупки|заказа|перевода|списания|к\s+списанию|в\s+рублях|в\s+валюте\s+счета|по\s+чеку|по\s+счету|по\s+смете)|` +
		`оплачено(?:\s|$|[:=≡.\-—(])|` +
		`grand\s+total|` +
		`total\s+(?:amount\s+)?(?:due|to\s+pay|payable)|` +
		`(?:total\s+)?amount\s+due|` +
		`balance\s+due|` +
		`final\s+total|` +
		`(?:invoice|estimate|order|receipt)\s+total|` +
		`total\s+(?:incl\.?|including|with)\s+(?:vat|tax)` +
		`)(?:\s|$|[:=≡.\-—(])`)

	reTier2Label = regexp.MustCompile(`^[\s*#>•\-]*(?:итого|итог|всего|сумма|total)(?:\s|$|[:=≡.\-—(])`)

	reExcludedAlways = regexp.MustCompile(`(?:^|[\s(:=\-/])(?:` +
		`без\s+ндс|в\s+т\.?\s*ч\.?|в\s+том\s+числе|сумма\s+ндс|итого\s+ндс|всего\s+ндс|налог|` +
		`промежуточн|подытог|подитог|без\s+скидки|до\s+скидки|прописью|` +
		`сдача|наличн|безналичн|электронн|банковской\s+карт|карт(?:ой|а)|получено|внесено|` +
		`комисс|остаток|баланс|доступн|` +
		`скидк|бонус|балл|кэшбэк|кешбэк|аванс|предоплат|залог|округлен|экономи|возврат|` +
		`цена|кол\-во|количество|наименован|тариф|пробег|одометр|` +
		`subtotal|sub\-total|sub\s+total|excl\.?\s*vat|excluding\s+vat|without\s+vat|before\s+tax|pre\-tax|pretax|net\s+amount|` +
		`change|cash|tendered|received|discount|savings|bonus|points|cashback|prepayment|deposit|rounding|tip|gratuity|refund|` +
		`unit\s+price|qty|quantity|description` +
		`)`)

	reExcludedVATWord = regexp.MustCompile(`(?:^|[\s(:=\-/])(?:ндс|vat|tax|gst|hst)(?:$|[\s):=\-/.,%])`)

	reExcludedSectionTotal = regexp.MustCompile(`(?:^|[\s*#>•\-])(?:` +
		`(?:итого|всего|сумма)\s+(?:по\s+)?(?:работ|услуг|запчаст|материал|товар|детал|позиц|наименован|штук|шт\.?|кол|литр|л\.?\b|час|нормо)|` +
		`стоимость\s+(?:работ|услуг|запчаст|материал)|` +
		`(?:parts|labor|labour|work|services?|materials?|items?|goods|qty|quantity|units?|liters?|litres?|hours?|discount|tax|vat)\s+total|` +
		`total\s+(?:parts|labor|labour|work|services?|materials?|items?|goods|qty|quantity|units?|liters?|litres?|hours?|discount|tax|vat|weight|volume)` +
		`)`)

	reSeparatorOnlyLine = regexp.MustCompile(`^[\s\-_=≡.*~•]+$`)
	reLeadingSeparators = regexp.MustCompile(`^(?:[:=≡—\s]|\.{2,}|-{2,})+`)

	// Rubles + kopecks split format like "12 450 руб. 50 коп."
	reRubKopSplit = regexp.MustCompile(`(?i)(-[\s\p{Zs}]*)?(\d{1,3}(?:[ \x{00A0}\x{2009}\x{202F}]\d{3})+|\d+)\s*(?:₽|руб(?:лей|ля|\.)?|р\.?)\s*(\d{1,2})\s*коп\.?`)

	// Percentage token like "20%" or "10,5%"
	rePercentToken = regexp.MustCompile(`\d+(?:[.,]\d+)?\s*%`)

	// Date or time token to avoid reading dates/times as monetary numbers.
	reDateOrTimeInTail = regexp.MustCompile(`\b\d{4}[\-/]\d{2}[\-/]\d{2}\b|\b\d{2}\.\d{2}\.\d{2,4}\b|\b\d{1,2}:\d{2}(?::\d{2})?\b`)

	// Numeric token with optional leading minus, grouped spaces/commas/dots, and any trailing numeric/unit context.
	reNumberCandidate = regexp.MustCompile(`(-[\s\p{Zs}]*|\(\s*)?(\d+(?:[ \x{00A0}\x{2009}\x{202F}]\d{3})*(?:[.,]\d+)*|\d+(?:[.,]\d+)+)(\s*\))?`)

	reNonCurrencyUnit = regexp.MustCompile(`(?i)^\s*(?:%|л\.?(?:$|[\s),;:/])|литр\p{L}*|кг\.?|г\.?(?:$|[\s),;:/])|шт\.?|штук|км\.?|km\b|pcs\b|н/?ч\b|ч\.?(?:$|[\s),;:/])|час\p{L}*|hrs?\b|мм\b|см\b|м\.?(?:$|[\s),;:/])|поз\.?|позиц\p{L}*)`)

	reSpaceThousands  = regexp.MustCompile(`^\d{1,3}(?:[ \x{00A0}\x{2009}\x{202F}]\d{3})+(?:[.,]\d{1,2})?$`)
	reCommaThousands  = regexp.MustCompile(`^\d{1,3}(?:,\d{3})+\.\d{1,2}$`)
	reDotThousands    = regexp.MustCompile(`^\d{1,3}(?:\.\d{3})+,\d{1,2}$`)
	reMultiCommaInt   = regexp.MustCompile(`^\d{1,3}(?:,\d{3}){2,}$`)
	rePlainDecimalNum = regexp.MustCompile(`^\d+(?:[.,]\d{1,2})?$`)
)

type amountState struct {
	amounts map[domain.Kopecks]struct{}
	invalid bool
}

func (s *amountState) addValid(k domain.Kopecks) {
	if s.amounts == nil {
		s.amounts = make(map[domain.Kopecks]struct{})
	}
	s.amounts[k] = struct{}{}
}

func (s *amountState) resolve() (domain.Kopecks, bool, bool) {
	// returns (amount, ok, seenAny)
	seen := s.invalid || len(s.amounts) > 0
	if s.invalid || len(s.amounts) != 1 {
		return 0, false, seen
	}
	for k := range s.amounts {
		return k, true, true
	}
	return 0, false, false
}

func extractAmount(lines []string) *domain.Kopecks {
	var tier1, tier2 amountState

	for i := 0; i < len(lines); i++ {
		rawLine := strings.TrimSpace(lines[i])
		if rawLine == "" {
			continue
		}
		norm := normalizeForMatch(rawLine)
		tier, tail, ok := classifyTotalLine(norm)
		if !ok {
			continue
		}

		res := parseTotalTail(tail)
		if res.empty {
			// Look ahead up to 2 lines (skipping blank or separator-only lines) for a value-only line.
			for j := i + 1; j < len(lines) && j <= i+2; j++ {
				nextRaw := strings.TrimSpace(lines[j])
				if nextRaw == "" || reSeparatorOnlyLine.MatchString(nextRaw) {
					continue
				}
				nextNorm := normalizeForMatch(nextRaw)
				if _, _, isLabel := classifyTotalLine(nextNorm); isLabel {
					break
				}
				if isExcludedNonValueLine(nextNorm) {
					break
				}
				nextRes := parseTotalTail(nextNorm)
				if !nextRes.empty && !nextRes.hasUnknownWords {
					res = nextRes
				}
				break
			}
		}

		if res.empty || res.hasUnknownWords {
			continue
		}

		target := &tier2
		if tier == 1 {
			target = &tier1
		}
		if res.invalid {
			target.invalid = true
		} else {
			target.addValid(res.amount)
		}
	}

	if k, ok, seen := tier1.resolve(); seen {
		if !ok {
			return nil
		}
		return &k
	}
	if k, ok, seen := tier2.resolve(); seen {
		if !ok {
			return nil
		}
		return &k
	}
	return nil
}

func classifyTotalLine(norm string) (tier int, tail string, ok bool) {
	if loc := reOneCSummaryLabel.FindStringIndex(norm); loc != nil {
		return 1, norm[loc[1]:], true
	}

	// Tier 1 labels (checked before VAT/discount exclusion so "итого с ндс" and
	// "итого с учетом скидки" are accepted, while excluded tails like "без ндс" or
	// "наличными" are still rejected).
	if loc := reTier1Label.FindStringIndex(norm); loc != nil {
		tailPart := norm[loc[1]:]
		if reExcludedAlways.MatchString(tailPart) {
			return 0, "", false
		}
		return 1, tailPart, true
	}

	if reExcludedAlways.MatchString(norm) || reExcludedVATWord.MatchString(norm) || reExcludedSectionTotal.MatchString(norm) {
		return 0, "", false
	}

	if loc := reTier2Label.FindStringIndex(norm); loc != nil {
		return 2, norm[loc[1]:], true
	}
	return 0, "", false
}

func isExcludedNonValueLine(norm string) bool {
	return reExcludedAlways.MatchString(norm) || reExcludedVATWord.MatchString(norm) || reExcludedSectionTotal.MatchString(norm)
}

type tailParseResult struct {
	amount          domain.Kopecks
	empty           bool
	invalid         bool
	hasUnknownWords bool
}

var allowedTailWords = map[string]bool{
	"руб": true, "рублей": true, "рубля": true, "рублях": true, "р": true,
	"коп": true, "копеек": true, "копейки": true,
	"rub": true, "rur": true,
	"в": true, "с": true, "ндс": true, "vat": true, "tax": true,
	"incl": true, "including": true, "with": true,
}

func parseTotalTail(tail string) tailParseResult {
	work := strings.TrimSpace(reLeadingSeparators.ReplaceAllString(strings.TrimSpace(tail), ""))
	if work == "" {
		return tailParseResult{empty: true}
	}

	// Reject lines with embedded unrecognized words (e.g. "TOTAL QUARTZ 9000 5W-30 3800.00").
	if tailHasUnknownWords(work) {
		return tailParseResult{hasUnknownWords: true}
	}

	// Strip dates, times, and percentages before extracting monetary numbers.
	cleaned := reDateOrTimeInTail.ReplaceAllString(work, " ")
	cleaned = rePercentToken.ReplaceAllString(cleaned, " ")

	found := make(map[domain.Kopecks]struct{})
	invalid := false

	// First extract explicit "X руб. Y коп." split amounts.
	cleaned = reRubKopSplit.ReplaceAllStringFunc(cleaned, func(match string) string {
		sub := reRubKopSplit.FindStringSubmatch(match)
		if len(sub) != 4 || sub[1] != "" {
			invalid = true
			return " "
		}
		kop, err := strconv.Atoi(sub[3])
		if err != nil || kop < 0 || kop > 99 {
			invalid = true
			return " "
		}
		whole := removeSpaceSeparators(sub[2])
		k, err := domain.ParseRublesToKopecks(fmt.Sprintf("%s.%02d", whole, kop))
		if err != nil || k <= 0 || k > maxReceiptKopecks {
			invalid = true
			return " "
		}
		found[k] = struct{}{}
		return " "
	})

	matches := reNumberCandidate.FindAllStringSubmatchIndex(cleaned, -1)
	for _, m := range matches {
		fullStart, fullEnd := m[0], m[1]
		signStart, signEnd := m[2], m[3]
		numStart, numEnd := m[4], m[5]
		closeParenStart, closeParenEnd := m[6], m[7]

		numStr := cleaned[numStart:numEnd]
		after := cleaned[fullEnd:]

		// Skip quantities/volumes/units (e.g. "3 шт.", "42.5 л", "20%").
		if reNonCurrencyUnit.MatchString(after) {
			continue
		}

		// Accounting negatives like "-3200.00" or "(3200.00)" are invalid totals.
		// Repeated dash leaders like "-----3200.00" are separators, not minus signs.
		if signStart >= 0 && signEnd > signStart {
			sign := strings.TrimSpace(cleaned[signStart:signEnd])
			if sign == "-" && !(signStart > 0 && cleaned[signStart-1] == '-') {
				invalid = true
				continue
			}
			if sign == "(" && closeParenStart >= 0 && closeParenEnd > closeParenStart {
				invalid = true
				continue
			}
		}

		// Reject leading lone decimal point like ".50", while allowing dot leaders "....3200.00".
		if fullStart > 0 && (cleaned[fullStart-1] == '.' || cleaned[fullStart-1] == ',') {
			isDotLeader := cleaned[fullStart-1] == '.' && fullStart >= 2 && cleaned[fullStart-2] == '.'
			if !isDotLeader {
				invalid = true
				continue
			}
		}
		if fullEnd < len(cleaned) && (cleaned[fullEnd] == '.' || cleaned[fullEnd] == ',') {
			// A trailing dot/comma is fine when it's punctuation at end or before space,
			// but not when followed immediately by another dot/comma/digit (e.g. "3200..50").
			if fullEnd+1 < len(cleaned) && (cleaned[fullEnd+1] == '.' || cleaned[fullEnd+1] == ',' || (cleaned[fullEnd+1] >= '0' && cleaned[fullEnd+1] <= '9')) {
				invalid = true
				continue
			}
		}

		k, ok := parseRublesAmount(numStr)
		if !ok {
			invalid = true
			continue
		}
		found[k] = struct{}{}
	}

	if invalid {
		return tailParseResult{invalid: true}
	}
	if len(found) == 0 {
		return tailParseResult{empty: true}
	}
	if len(found) > 1 {
		return tailParseResult{invalid: true}
	}
	for k := range found {
		return tailParseResult{amount: k}
	}
	return tailParseResult{empty: true}
}

func tailHasUnknownWords(tail string) bool {
	runes := []rune(tail)
	i := 0
	for i < len(runes) {
		if !unicode.IsLetter(runes[i]) {
			i++
			continue
		}
		// Letters attached to digits like "5w" in "5w-30" are product specs, not currency.
		if i > 0 && unicode.IsDigit(runes[i-1]) {
			// Allow currency suffixes directly attached to digits like "3200р" or "3200руб" or "3200rub" or "42л" / "3шт".
			j := i
			for j < len(runes) && unicode.IsLetter(runes[j]) {
				j++
			}
			word := string(runes[i:j])
			if !allowedTailWords[word] && word != "л" && word != "шт" && word != "кг" && word != "г" && word != "ч" && word != "м" {
				return true
			}
			i = j
			continue
		}
		j := i
		for j < len(runes) && unicode.IsLetter(runes[j]) {
			j++
		}
		word := string(runes[i:j])
		if !allowedTailWords[word] && word != "шт" && word != "поз" && word != "л" {
			return true
		}
		i = j
	}
	return false
}

func parseRublesAmount(raw string) (domain.Kopecks, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return 0, false
	}

	var normalized string
	switch {
	case reCommaThousands.MatchString(s):
		normalized = strings.ReplaceAll(s, ",", "")
	case reDotThousands.MatchString(s):
		normalized = strings.ReplaceAll(s, ".", "")
	case reMultiCommaInt.MatchString(s):
		normalized = strings.ReplaceAll(s, ",", "")
	case reSpaceThousands.MatchString(s):
		normalized = removeSpaceSeparators(s)
	case rePlainDecimalNum.MatchString(s):
		normalized = s
	default:
		// Reject ambiguous/malformed values (e.g. 3 decimal places like "3200.125" or "1,250").
		return 0, false
	}

	k, err := domain.ParseRublesToKopecks(normalized)
	if err != nil || k <= 0 || k > maxReceiptKopecks {
		return 0, false
	}
	return k, true
}

func removeSpaceSeparators(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		if unicode.IsSpace(r) {
			continue
		}
		b.WriteRune(r)
	}
	return b.String()
}

var (
	reExcludedDateLine = regexp.MustCompile(`(?:^|[\s(:=\-/])(?:` +
		`действителен|действует\s+до|срок\s+действия|годен\s+до|срок\s+годности|` +
		`гарантия|оплатить\s+до|срок\s+оплаты|следующее\s+то|выдан|дата\s+выпуска|год\s+выпуска|` +
		`дата\s+(?:рождения|доставки|поставки|формирования(?:\s+документа)?|печати|распечатки|выгрузки|отправки|публикации)|` +
		`сформирован\p{L}*|огрн|срок\s+поставки|плановая\s+дата|` +
		`valid\s+(?:until|thru|through|to)|expires|expiry|exp\.?\s*date|due\s+date|payment\s+due|pay\s+by|` +
		`warranty|next\s+service|dob\b|date\s+of\s+birth|delivery\s+date|generated\s+(?:at|on)|printed\s+(?:at|on)` +
		`)`)

	reCodeOrIDLine = regexp.MustCompile(`(?:^|[\s(:=\-/])(?:арт\.?|артикул|код|sku|part|vin|инн|кпп|фн|фд|фп|фпд|версия|ver\.?)(?:$|[\s:.\-/])`)

	reLabeledDateLine = regexp.MustCompile(`(?:^|[\s*#>•\-(\[,;])(?:` +
		`дата(?:\s+(?:чека|оплаты|документа|покупки|оформления|составления|и\s+время|операции|продажи|платежа|перевода|списания|зачисления|и\s+время\s+операции))?|` +
		`(?:(?:чек|счет|заказ[\-\s]?наряд|смета|акт|квитанция|накладная|договор)[^\n]{0,30}\s|№\s*[0-9a-zа-я/\-]+\s+)от(?:$|[^\p{L}\p{M}\p{N}_])|` +
		`(?:receipt\s+|invoice\s+|order\s+|estimate\s+|payment\s+|transaction\s+)?date\b|` +
		`paid\s+on\b|issued\b` +
		`)`)

	reDateISO     = regexp.MustCompile(`(?:^|[^\d\p{L}./\-])(\d{4})[\-/](\d{2})[\-/](\d{2})(?:$|[^\d\p{L}./\-]|t\d{2}:\d{2})`)
	reDateRULong  = regexp.MustCompile(`(?:^|[^\d\p{L}./\-])(\d{2})\.(\d{2})\.(\d{4})(?:$|[^\d\p{L}./\-]|г(?:\.|$|[^\p{L}]))`)
	reDateRUShort = regexp.MustCompile(`(?:^|[^\d\p{L}./\-])(\d{2})\.(\d{2})\.(\d{2})(?:$|[^\d\p{L}./\-]|г(?:\.|$|[^\p{L}]))`)
	reDateRUText  = regexp.MustCompile(`(?:^|[^\d\p{L}])«?(\d{1,2})»?\s+(января|янв\.?|февраля|фев\.?|февр\.?|марта|мар\.?|апреля|апр\.?|мая|май|июня|июн\.?|июля|июл\.?|августа|авг\.?|сентября|сен\.?|сент\.?|октября|окт\.?|ноября|ноя\.?|нояб\.?|декабря|дек\.?)\s+(\d{4})(?:$|[^\d]|г\.?)`)
	reDateENDMY   = regexp.MustCompile(`(?:^|[^\d\p{L}])(\d{1,2})\s+(january|jan\.?|february|feb\.?|march|mar\.?|april|apr\.?|may|june|jun\.?|july|jul\.?|august|aug\.?|september|sep\.?|sept\.?|october|oct\.?|november|nov\.?|december|dec\.?)\s*,?\s*(\d{4})(?:$|[^\d])`)
	reDateENMDY   = regexp.MustCompile(`(?:^|[^\d\p{L}])(january|jan\.?|february|feb\.?|march|mar\.?|april|apr\.?|may|june|jun\.?|july|jul\.?|august|aug\.?|september|sep\.?|sept\.?|october|oct\.?|november|nov\.?|december|dec\.?)\s+(\d{1,2})\s*,\s*(\d{4})(?:$|[^\d])`)

	// Detect likely date-looking numeric strings on labeled lines so an invalid labeled date
	// (e.g. "Дата: 32.13.2025") prevents falling back to an unrelated date elsewhere.
	reAnyDateShape = regexp.MustCompile(`\b(?:\d{4}[\-/]\d{2}[\-/]\d{2}|\d{2}\.\d{2}\.\d{2,4}|\d{2}/\d{2}/\d{4})\b`)
)

var monthNames = map[string]int{
	"января": 1, "янв": 1,
	"февраля": 2, "фев": 2, "февр": 2,
	"марта": 3, "мар": 3,
	"апреля": 4, "апр": 4,
	"мая": 5, "май": 5,
	"июня": 6, "июн": 6,
	"июля": 7, "июл": 7,
	"августа": 8, "авг": 8,
	"сентября": 9, "сен": 9, "сент": 9,
	"октября": 10, "окт": 10,
	"ноября": 11, "ноя": 11, "нояб": 11,
	"декабря": 12, "дек": 12,
	"january": 1, "jan": 1,
	"february": 2, "feb": 2,
	"march": 3, "mar": 3,
	"april": 4, "apr": 4,
	"may":  5,
	"june": 6, "jun": 6,
	"july": 7, "jul": 7,
	"august": 8, "aug": 8,
	"september": 9, "sep": 9, "sept": 9,
	"october": 10, "oct": 10,
	"november": 11, "nov": 11,
	"december": 12, "dec": 12,
}

func extractDate(lines []string, now time.Time) *string {
	minDate := time.Date(minPlausibleYear, time.January, 1, 0, 0, 0, 0, time.UTC)
	maxDate := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC).AddDate(0, 0, maxFutureDays)

	tier1 := make(map[string]struct{})
	tier2 := make(map[string]struct{})
	tier1Invalid := false

	for _, rawLine := range lines {
		line := strings.TrimSpace(rawLine)
		if line == "" {
			continue
		}
		norm := normalizeForMatch(line)
		if reExcludedDateLine.MatchString(norm) {
			continue
		}

		labeled := reLabeledDateLine.MatchString(norm)
		if !labeled && reCodeOrIDLine.MatchString(norm) {
			continue
		}

		found, hadInvalidShape := parseDatesInLine(norm, minDate, maxDate)
		if labeled {
			if hadInvalidShape {
				tier1Invalid = true
			}
			for _, d := range found {
				tier1[d] = struct{}{}
			}
		} else {
			for _, d := range found {
				tier2[d] = struct{}{}
			}
		}
	}

	if tier1Invalid || len(tier1) > 1 {
		return nil
	}
	if len(tier1) == 1 {
		for d := range tier1 {
			val := d
			return &val
		}
	}
	if len(tier2) == 1 {
		for d := range tier2 {
			val := d
			return &val
		}
	}
	return nil
}

func parseDatesInLine(norm string, minDate, maxDate time.Time) ([]string, bool) {
	var valid []string
	var invalid bool
	seen := make(map[string]bool)
	matchedSpans := make([][2]int, 0)

	addDate := func(year, month, day int, start, end int) {
		matchedSpans = append(matchedSpans, [2]int{start, end})
		iso, ok := validatePlausibleDate(year, month, day, minDate, maxDate)
		if !ok {
			invalid = true
			return
		}
		if !seen[iso] {
			seen[iso] = true
			valid = append(valid, iso)
		}
	}

	// 1. ISO YYYY-MM-DD / YYYY/MM/DD
	for _, m := range dateMatches(reDateISO, norm) {
		y, _ := strconv.Atoi(norm[m[2]:m[3]])
		mo, _ := strconv.Atoi(norm[m[4]:m[5]])
		d, _ := strconv.Atoi(norm[m[6]:m[7]])
		addDate(y, mo, d, m[2], m[7])
	}

	// 2. Russian DD.MM.YYYY
	for _, m := range dateMatches(reDateRULong, norm) {
		d, _ := strconv.Atoi(norm[m[2]:m[3]])
		mo, _ := strconv.Atoi(norm[m[4]:m[5]])
		y, _ := strconv.Atoi(norm[m[6]:m[7]])
		addDate(y, mo, d, m[2], m[7])
	}

	// 3. Russian DD.MM.YY (skip spans already covered by DD.MM.YYYY)
	for _, m := range dateMatches(reDateRUShort, norm) {
		if overlapsAny(m[2], m[7], matchedSpans) {
			continue
		}
		d, _ := strconv.Atoi(norm[m[2]:m[3]])
		mo, _ := strconv.Atoi(norm[m[4]:m[5]])
		yy, _ := strconv.Atoi(norm[m[6]:m[7]])
		addDate(2000+yy, mo, d, m[2], m[7])
	}

	// 4. Russian textual month: "18 апреля 2025"
	for _, m := range dateMatches(reDateRUText, norm) {
		d, _ := strconv.Atoi(norm[m[2]:m[3]])
		monKey := strings.TrimSuffix(norm[m[4]:m[5]], ".")
		y, _ := strconv.Atoi(norm[m[6]:m[7]])
		if mo, ok := monthNames[monKey]; ok {
			addDate(y, mo, d, m[2], m[7])
		}
	}

	// 5. English textual month: "18 Apr 2025" and "Apr 18, 2025"
	for _, m := range dateMatches(reDateENDMY, norm) {
		d, _ := strconv.Atoi(norm[m[2]:m[3]])
		monKey := strings.TrimSuffix(norm[m[4]:m[5]], ".")
		y, _ := strconv.Atoi(norm[m[6]:m[7]])
		if mo, ok := monthNames[monKey]; ok {
			addDate(y, mo, d, m[2], m[7])
		}
	}
	for _, m := range dateMatches(reDateENMDY, norm) {
		monKey := strings.TrimSuffix(norm[m[2]:m[3]], ".")
		d, _ := strconv.Atoi(norm[m[4]:m[5]])
		y, _ := strconv.Atoi(norm[m[6]:m[7]])
		if mo, ok := monthNames[monKey]; ok {
			addDate(y, mo, d, m[2], m[7])
		}
	}

	// If a labeled line produced no valid date yet contained a date-shaped token
	// (e.g. "Дата: 32.13.2025", "Дата: 18.04.2035", or ambiguous "Date: 04/05/2025"),
	// flag it so callers do not fall back to an unrelated date elsewhere.
	return valid, invalid || (len(valid) == 0 && reAnyDateShape.MatchString(norm))
}

// Date patterns capture three components and consume adjacent separators.
// Keep the ending separator available for a second date on the same line.
func dateMatches(pattern *regexp.Regexp, line string) [][]int {
	var matches [][]int
	for offset := 0; offset < len(line); {
		match := pattern.FindStringSubmatchIndex(line[offset:])
		if match == nil {
			break
		}
		for i := range match {
			match[i] += offset
		}
		matches = append(matches, match)
		offset = match[7]
	}
	return matches
}

func overlapsAny(start, end int, spans [][2]int) bool {
	for _, s := range spans {
		if start < s[1] && end > s[0] {
			return true
		}
	}
	return false
}

func validatePlausibleDate(year, month, day int, minDate, maxDate time.Time) (string, bool) {
	if year < minPlausibleYear || month < 1 || month > 12 || day < 1 || day > 31 {
		return "", false
	}
	t := time.Date(year, time.Month(month), day, 0, 0, 0, 0, time.UTC)
	if t.Year() != year || int(t.Month()) != month || t.Day() != day {
		return "", false
	}
	if t.Before(minDate) || t.After(maxDate) {
		return "", false
	}
	iso := t.Format(time.DateOnly)
	if err := domain.ValidateDate("date", iso); err != nil {
		return "", false
	}
	return iso, true
}
