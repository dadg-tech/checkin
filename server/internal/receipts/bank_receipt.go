package receipts

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"checkin/server/internal/banknotice"
	"checkin/server/internal/domain"
)

type documentProfile struct {
	fiscal     bool
	strongOFD  bool
	ofd        bool
	yandex     bool
	bank       bool
	categories bool
	kind       DocumentKind
}

var (
	reStrongOFD = regexp.MustCompile(`(?i)(?:офд|такском|платформа\s+офд|первый\s+офд|контур(?:\.|\s)*офд|яндекс\s+офд|яндекс\s+заправк|yandex\s+zaprav|ya\s+zapravki|yazapravki|электронн\p{L}*\s+чек|кассов\p{L}*\s+чек|фискальн\p{L}*\s+чек|чек\s+об\s+оплате)`)
	reYandex    = regexp.MustCompile(`(?i)(?:яндекс\s+заправк|yandex\s+zaprav|ya\s+zapravki|yazapravki)`)
	reFiscal    = regexp.MustCompile(`(?i)(?:кассов\p{L}*\s+чек|фискальн\p{L}*\s+чек|электронн\p{L}*\s+чек|офд|(?:^|[^\p{L}])(?:фн|фд|фп|фпд|ккт|рн\s+ккт)(?:$|[^\p{L}])|смена\s*№?\s*\d|приход(?:\s|$))`)
	reBank      = regexp.MustCompile(`(?i)(?:` +
		`(?:^|[^\p{L}])(?:т|t)[-‑–— ]?(?:банк|bank)(?:$|[^\p{L}])|тинькофф|tinkoff|` +
		`(?:^|[^\p{L}])сбер(?:банк(?: онлайн)?)?(?:$|[^\p{L}])|sber(?:bank)?|` +
		`(?:альфа|alfa)[-‑–— ]?(?:банк|bank)|alfabank|` +
		`(?:^|[^\p{L}])втб(?:\s*онлайн)?(?:$|[^\p{L}])|(?:^|[^\p{L}])vtb(?:$|[^\p{L}])|` +
		`(?:озон|ozon)\s*(?:банк|bank)|` +
		`(?:яндекс|yandex)\s*(?:п[эе]й|pay)|` +
		`(?:райффайзен|raiffeisen)(?:\s*банк)?|` +
		`(?:^|[^\p{L}])сбп(?:$|[^\p{L}])|система\s+быстрых\s+платежей|` +
		`(?:^|[^\p{L}])квитанци[яи](?:$|[^\p{L}])|чек\s+по\s+операции|подтверждение\s+(?:операции|перевода|платежа)|документ\s+об\s+операции` +
		`)`)

	reBankAmount = regexp.MustCompile(`(?i)(?:сумма(?:\s+(?:операции|перевода|платежа|оплаты|списания|к\s+списанию|в\s+рублях|в\s+валюте\s+счета))?|итого(?:\s+(?:к\s+списанию|к\s+оплате|списано))?|всего\s+к\s+оплате|оплачено|оплата|списано|списание)\s*(?:[:=]\s*|—\s*)?([+−–-])?\s*(\d{1,3}(?:[ \x{00A0}\x{2009}\x{202F}]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)(?:\s*(?:₽|руб(?:лей|ля|\.)?|р\.?|rub|rur))?(?:\s*(\d{1,2})\s*коп\.?)?(?:\s|$|[),;])`)

	reWorkOrder = regexp.MustCompile(`(?i)(?:заказ[-\s]?наряд|выполненн\p{L}*\s+работ|наименован\p{L}*\s+(?:работ|услуг|запчаст)|(?:^|\n)\s*(?:работы|услуги|запчасти)\s*:)`)

	reBankMerchantLabel  = regexp.MustCompile(`(?i)^(?:получатель(?:\s+(?:платежа|перевода|средств))?|наименование\s+получателя|кому|мерчант|merchant|продавец|торговая\s+точка|торговец)(?:\s*[:=\-—–]\s*|\s+|$)`)
	reBankPurposeLabel   = regexp.MustCompile(`(?i)^(?:назначение(?:\s+платежа)?|описание(?:\s+операции)?|комментарий|примечание|товар(?:\s*[/и]\s*|\s+)услуга|услуга|наименование\s+платежа|категория\s+платежа|цель\s+перевода)(?:\s*[:=\-—–]\s*|\s+|$)`)
	reReceiptSellerLabel = regexp.MustCompile(`(?i)^(?:продавец|пользователь|организация|наименование\s+(?:продавца|организации|пользователя)|владелец(?:\s+азс)?|место\s+расчетов|обособленное\s+подразделение|торговая\s+точка)(?:\s*[:=\-—–]\s*|\s+|$)`)
	reReceiptPlaceLabel  = regexp.MustCompile(`(?i)^(?:азс|автозаправочная\s+станция)(?:\s*[:=\-—–]\s*|\s+|$)`)

	reLabelMetadata = regexp.MustCompile(`(?i)^(?:дата|время|сумма|итого|всего|к оплате|комисси|ндс|статус|номер|№|счет|сч[её]т|карт|инн|кпп|бик|банк|филиал|офд|фн|фд|фп|ккт|смена|чек|кассир|приход|расход|остаток|баланс|доступно|получатель|отправитель|назначение|описание|комментарий|телефон|адрес|продавец|пользователь|место расчетов|товар|услуга|покупатель)`)
	reLegalPrefix   = regexp.MustCompile(`(?i)^(?:ооо|оао|зао|пао|ао|ип|нко|фгуп|мбоу)\s+`)
	reSensitiveIDs  = regexp.MustCompile(`(?:\d[ -]?){12,}|\*{2,}\d+|\d{4}\s*\*+\s*\d{2,4}`)
	reHeaderCompany = regexp.MustCompile(`(?i)^(?:ооо|ао|зао|пао|ип|азс)\b`)
)

func classifyDocument(lines []string) documentProfile {
	text := strings.ToLower(strings.ReplaceAll(strings.Join(lines, "\n"), "ё", "е"))
	profile := documentProfile{
		strongOFD: reStrongOFD.MatchString(text),
		yandex:    reYandex.MatchString(text),
		fiscal:    reFiscal.MatchString(text),
	}
	profile.fiscal = profile.fiscal || profile.strongOFD
	profile.ofd = profile.strongOFD
	workOrder := reWorkOrder.MatchString(text)
	profile.bank = !profile.fiscal && !profile.yandex && !workOrder && reBank.MatchString(text)
	profile.categories = profile.fiscal || profile.yandex
	switch {
	case profile.bank:
		profile.kind = DocumentBankReceipt
	case profile.strongOFD || profile.yandex:
		profile.kind = DocumentOFDReceipt
	default:
		profile.kind = DocumentGeneric
	}
	return profile
}

func extractBankAmount(lines []string) (*domain.Kopecks, bool) {
	amounts := make(map[domain.Kopecks]struct{})
	negative := false
	for _, line := range lines {
		for _, match := range reBankAmount.FindAllStringSubmatch(line, -1) {
			if len(match) < 4 {
				continue
			}
			sign := strings.TrimSpace(match[1])
			if sign != "" && sign != "+" {
				negative = true
				continue
			}
			amount, ok := parseBankAmount(match[2], match[3])
			if !ok {
				continue
			}
			amounts[amount] = struct{}{}
		}
	}
	if negative {
		return nil, true
	}
	if len(amounts) != 1 {
		return nil, false
	}
	for amount := range amounts {
		value := amount
		return &value, false
	}
	return nil, false
}

func parseBankAmount(raw, kopecks string) (domain.Kopecks, bool) {
	if kopecks == "" {
		return parseRublesAmount(raw)
	}
	if strings.ContainsAny(raw, ".,") {
		return 0, false
	}
	kop, err := strconv.Atoi(kopecks)
	if err != nil || kop < 0 || kop > 99 {
		return 0, false
	}
	whole := removeSpaceSeparators(raw)
	k, err := domain.ParseRublesToKopecks(fmt.Sprintf("%s.%02d", whole, kop))
	if err != nil || k <= 0 || k > maxReceiptKopecks {
		return 0, false
	}
	return k, true
}

func extractBankReceiptDetails(lines []string) (merchant, purpose string, category domain.Category) {
	merchant = cleanMerchantName(extractLabeledValue(lines, reBankMerchantLabel))
	purpose = cleanLabelValue(extractLabeledValue(lines, reBankPurposeLabel), 300)
	full := strings.Join(lines, "\n")
	canonical, matched := banknotice.MatchMerchant(merchant + " " + purpose)
	if canonical == "" {
		canonical, matched = banknotice.MatchMerchant(full)
	}
	if canonical != "" {
		merchant = canonical
	}
	if matched.Valid() {
		category = matched
	} else {
		category = categoryHint(merchant + " " + purpose + " " + full)
	}
	return merchant, purpose, category
}

func extractReceiptSeller(lines []string, profile documentProfile) string {
	if seller := cleanMerchantName(extractLabeledValue(lines, reReceiptSellerLabel)); seller != "" {
		if canonical, _ := banknotice.MatchMerchant(seller); canonical != "" {
			return canonical
		}
		return seller
	}
	if place := cleanMerchantName(extractLabeledValue(lines, reReceiptPlaceLabel)); place != "" && !strings.HasPrefix(place, "№") {
		if canonical, _ := banknotice.MatchMerchant(place); canonical != "" {
			return canonical
		}
		return place
	}
	full := strings.Join(lines, "\n")
	if canonical, _ := banknotice.MatchMerchant(full); canonical != "" {
		return canonical
	}
	if profile.yandex {
		return "Яндекс Заправки"
	}
	limit := min(len(lines), 8)
	for _, raw := range lines[:limit] {
		line := cleanMerchantName(strings.TrimSpace(raw))
		if line == "" || reLabelMetadata.MatchString(line) {
			continue
		}
		if reHeaderCompany.MatchString(line) {
			return line
		}
	}
	return ""
}

func applyReceiptHints(draft *Draft, lines []string, profile documentProfile) {
	var nonPersonal []domain.ReceiptItem
	for _, item := range draft.Items {
		if !item.Personal {
			nonPersonal = append(nonPersonal, item)
		}
	}
	if len(nonPersonal) == 1 {
		if draft.Category == "" {
			draft.Category = nonPersonal[0].Category
		}
		if draft.LitersML == nil {
			draft.LitersML = nonPersonal[0].LitersML
		}
	} else if len(nonPersonal) > 1 {
		same := true
		allFuel, allLiters := true, true
		var totalML int64
		for _, item := range nonPersonal {
			if item.Category != nonPersonal[0].Category {
				same = false
			}
			if item.Category != domain.Fuel {
				allFuel = false
			}
			if item.LitersML == nil {
				allLiters = false
			} else {
				totalML += *item.LitersML
			}
		}
		if same && nonPersonal[0].Category != "" {
			draft.Category = nonPersonal[0].Category
		}
		if allFuel {
			draft.Category = domain.Fuel
			if allLiters {
				value := totalML
				draft.LitersML = &value
			}
		}
	}
	if draft.Category == "" || draft.LitersML == nil {
		if _, ml, ok := findFuelInLines(lines); ok {
			if draft.Category == "" {
				draft.Category = domain.Fuel
			}
			if draft.LitersML == nil && ml != nil {
				draft.LitersML = ml
			}
		} else if draft.Category == "" {
			draft.Category = categoryHint(draft.Comment + "\n" + strings.Join(lines, "\n"))
		}
	}
	if draft.Category == "" {
		draft.Category = categoryHint(draft.Comment)
	}
}

var (
	reFuelQuantityLine = regexp.MustCompile(`(?i)^\s*(?:(?:количество|кол-?во)\s*[:=]?\s*)?\d{1,4}(?:[.,]\d{1,3})?\s*(?:л|литр(?:а|ов)?|l)(?:$|[\s),;.]|[xх*×=])`)
	reQuantityLabel    = regexp.MustCompile(`(?i)^\s*(?:количество|кол-?во)\s*[:=]?\s*$`)
)

func findFuelInLines(lines []string) (bool, *int64, bool) {
	found := false
	for i, raw := range lines {
		if !reFuelItem.MatchString(normalizeForMatch(raw)) {
			continue
		}
		found = true
		if match := reItemLiters.FindStringSubmatch(raw); match != nil {
			if ml := parseLitersSubmatch(match); ml != nil {
				return true, ml, true
			}
		}
		quantityNext := false
		for j := i + 1; j < len(lines) && j <= i+2; j++ {
			next := strings.TrimSpace(lines[j])
			if next == "" {
				continue
			}
			if reQuantityLabel.MatchString(next) {
				quantityNext = true
				continue
			}
			if !reFuelQuantityLine.MatchString(next) {
				break
			}
			if match := reItemLiters.FindStringSubmatch(next); match != nil {
				if ml := parseLitersSubmatch(match); ml != nil {
					return true, ml, true
				}
			}
			if !quantityNext {
				break
			}
		}
	}
	return found, nil, found
}

func parseLitersSubmatch(match []string) *int64 {
	if len(match) < 2 || match[1] == "" {
		return nil
	}
	fraction := "000"
	if len(match) > 2 {
		fraction = match[2] + "000"[:3-min(len(match[2]), 3)]
		if len(match[2]) > 3 {
			fraction = match[2][:3]
		}
	}
	ml, err := strconv.ParseInt(match[1]+fraction, 10, 64)
	if err != nil || ml <= 0 || ml > 1_000_000 {
		return nil
	}
	return &ml
}

func extractLabeledValue(lines []string, label *regexp.Regexp) string {
	for i, raw := range lines {
		line := strings.TrimSpace(raw)
		if line == "" {
			continue
		}
		loc := label.FindStringIndex(line)
		if loc == nil || loc[0] != 0 {
			continue
		}
		value := strings.TrimSpace(line[loc[1]:])
		value = strings.TrimLeft(value, " :=-—–\t")
		if value == "" {
			for j := i + 1; j < len(lines) && j <= i+2; j++ {
				next := strings.TrimSpace(lines[j])
				if next == "" {
					continue
				}
				if reLabelMetadata.MatchString(next) || isBankLabelLine(next) {
					break
				}
				value = next
				break
			}
		}
		if value = cleanLabelValue(value, 300); value != "" {
			return value
		}
	}
	return ""
}

func isBankLabelLine(line string) bool {
	return reBankMerchantLabel.MatchString(line) || reBankPurposeLabel.MatchString(line) ||
		reReceiptSellerLabel.MatchString(line) || reReceiptPlaceLabel.MatchString(line)
}

func cleanLabelValue(value string, limit int) string {
	value = strings.Join(strings.Fields(value), " ")
	value = reSensitiveIDs.ReplaceAllString(value, " ")
	value = strings.Join(strings.Fields(value), " ")
	value = strings.Trim(value, " \t:;,-—–")
	if utf8.RuneCountInString(value) > limit {
		runes := []rune(value)
		value = strings.TrimSpace(string(runes[:limit]))
	}
	return value
}

func cleanMerchantName(value string) string {
	value = cleanLabelValue(value, 160)
	if value == "" {
		return ""
	}
	trimmed := strings.Trim(value, "\"'«»` ")
	if trimmed != "" {
		value = trimmed
	}
	if stripped := strings.TrimSpace(reLegalPrefix.ReplaceAllString(value, "")); stripped != "" {
		value = strings.Trim(stripped, "\"'«»` ")
	}
	return value
}

var (
	reCategoryFuelKeywords = []string{
		"бензин", "бенз", "топлив", "азс", "заправк", "дизел", "дт", "аи-92", "аи-95", "аи-98", "аи-100",
		"аи92", "аи95", "аи98", "аи100", "керосин", "пропан", "метан", "нефт", "лукойл", "газпромнефт",
		"роснефт", "татнефт", "башнефт", "тебойл", "fuel", "petrol", "gas station",
	}
	reCategoryWashKeywords = []string{
		"мойк", "автомойк", "химчистк", "детейлинг", "полировк", "wash", "car wash", "detailing",
	}
	reCategoryParkingKeywords = []string{
		"парковк", "паркинг", "стоянк", "платная дорог", "платной дорог", "транспондер", "автодор",
		"зсд", "цкад", "платон", "parking", "toll",
	}
	reCategoryInsuranceKeywords = []string{
		"страхов", "осаго", "каско", "полис", "техосмотр", "госпошлин", "пошлин", "гибдд", "insurance",
	}
	reCategoryTiresKeywords   = []string{"шины", "резина", "резины", "покрышк", "tires"}
	reCategoryServiceKeywords = []string{
		"сервис", "ремонт", "техобслуж", "техническ", "запчаст", "автозапчаст", "масл", "фильтр", "колодк",
		"свеч", "диагност", "кузовн", "покраск", "шиномонтаж", "exist", "emex", "autodoc", "евроавто",
		"вилгуд", "fit service", "автосервис", "мотосервис", "сто", "услуг", "service",
	}
	reCategoryOtherKeywords = []string{
		"штраф", "омывайк", "незамерзайк", "аксессуар", "дворник", "коврик", "other", "разное", "прочее",
	}
)

func categoryHint(text string) domain.Category {
	if _, cat := banknotice.MatchMerchant(text); cat.Valid() {
		return cat
	}
	lower := strings.ToLower(strings.ReplaceAll(text, "ё", "е"))
	for _, keywords := range []struct {
		category domain.Category
		words    []string
	}{
		{domain.Fuel, reCategoryFuelKeywords},
		{domain.Wash, reCategoryWashKeywords},
		{domain.Parking, reCategoryParkingKeywords},
		{domain.Insurance, reCategoryInsuranceKeywords},
		{domain.TireExpense, reCategoryTiresKeywords},
		{domain.Service, reCategoryServiceKeywords},
		{domain.Other, reCategoryOtherKeywords},
	} {
		for _, word := range keywords.words {
			if word == "сто" || word == "дт" {
				if containsDelimitedWord(lower, word) {
					return keywords.category
				}
				continue
			}
			if strings.Contains(lower, word) {
				return keywords.category
			}
		}
	}
	return ""
}

func containsDelimitedWord(text, word string) bool {
	offset := 0
	for {
		index := strings.Index(text[offset:], word)
		if index < 0 {
			return false
		}
		index += offset
		end := index + len(word)
		prev, _ := utf8.DecodeLastRuneInString(text[:index])
		next, _ := utf8.DecodeRuneInString(text[end:])
		if (index == 0 || !unicode.IsLetter(prev)) && (end >= len(text) || !unicode.IsLetter(next)) {
			return true
		}
		offset = index + 1
		if offset >= len(text) {
			return false
		}
	}
}
