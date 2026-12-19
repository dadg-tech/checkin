package receipts

import (
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"checkin/server/internal/domain"
)

// MaxReceiptItems bounds the number of line items returned for review.
const MaxReceiptItems = 50

const itemPrice = domain.RublesPattern + `\s*(?:₽|руб(?:лей|ля|\.)?|р\.?|rub)?$`

var (
	// Split typed lists only after a price, never at a decimal comma.
	reItemSeparator     = regexp.MustCompile(`(?i)(\d(?:\s*(?:₽|руб(?:лей|ля|\.)?|р\.?))?)(?:\s*;\s*|,\s+|\s+и\s+)(\p{L})`)
	reNotPurchase       = regexp.MustCompile(`^(?:работы|запчасти)(?:$|:)|(?:^|[^\p{L}])(?:возврат|refund|заказ[ -]?наряд|смета|счет на оплату)(?:$|[^\p{L}])`)
	reServiceWords      = regexp.MustCompile(`(?:^|[^\p{L}])(?:замена|ремонт|диагностика)(?:$|[^\p{L}])`)
	reReceiptInfo       = regexp.MustCompile(`^(?:ооо|ип|азс|азк|трк|касс\p{L}*|чек|смена|ккт|инн|фн|фд|фпд?|рн|сайт|телефон|адрес|режим работы|оплат\p{L}*|оплачено|банковск\p{L}*|безнал|сбп|итог\p{L}*|сумма|всего|дата|приход|ндс|артикул|номер|пробег|продавец|пользователь|покупатель|место расчетов|кассир|срок|памятка)(?:$|[^\p{L}])`)
	reItemNumber        = regexp.MustCompile(`^(?:\d+[.)]\s*|[•#*]\s*)`)
	reSpacedGrade       = regexp.MustCompile(`(?i)([аa][иi])\s+(80|92|95|98|100)\b`)
	reItemPrice         = regexp.MustCompile(`(?i)(?:^|[\s:=₽—…])` + itemPrice)
	reSignedPrice       = regexp.MustCompile(`(?i)(?:^|[\s:=₽])[+−-]\s*` + itemPrice)
	reUnitPrice         = regexp.MustCompile(`(?i)(?:\d|л\.?|шт\.?|кг|г)\s*[хx*×]$`)
	reItemMath          = regexp.MustCompile(`(?i)(?:^|\s)\d+(?:[.,]\d+)?\s*(?:шт\.?|л\.?|литр\p{L}*|кг|г)?\s*[*хx×]\s*\d+(?:[.,]\d+)?\s*(?:₽|руб\.?|р\.?)?$`)
	reItemQuantity      = regexp.MustCompile(`(?i)(?:^|\s)\d+(?:[.,]\d+)?\s*(?:шт\.?|л\.?|литр\p{L}*|кг|г)$`)
	reItemLiters        = regexp.MustCompile(`(?i)(?:^|[^\d])(\d{1,4})(?:[.,](\d{1,3}))?\s*(?:л|литр(?:а|ов)?|l)(?:$|[^\p{L}]|[хx])`)
	rePriceLine         = regexp.MustCompile(`(?i)^\s*(?:сумма|стоимость|цена|итого|всего|к оплате)\s*[:=\-—]?\s*$`)
	reUnitPriceLine     = regexp.MustCompile(`(?i)^\s*(?:цена|стоимость)\s*[:=\-—]?\s*\d`)
	rePricePerUnitLine  = regexp.MustCompile(`(?i)^\s*(?:цена|стоимость)\s*[:=\-—]?\s*\d+(?:[.,]\d+)?\s*(?:₽|руб\.?|р\.?)?(?:\s*/\s*л)?\s*$`)
	reLabeledDetail     = regexp.MustCompile(`(?i)(?:^|\s)(?:сумма|стоимость|цена|кол-?во|количество)\s*[:=]?\s*\d+(?:[.,]\d+)?\s*(?:₽|руб\.?|р\.?)?(?:\s*/\s*л)?(?:\s*(?:л|шт\.?|кг|г))?`)
	reTrailingItemLabel = regexp.MustCompile(`(?i)(?:^|\s)(?:сумма|стоимость|цена|кол-?во|количество)\s*[:=]?\s*$`)
	reVolumePrice       = regexp.MustCompile(`(?i)(?:^|\s)\d+(?:[.,]\d+)?\s*(?:л|литр(?:а|ов)?|l|шт\.?|кг|г)(?:\s+\d+(?:[.,]\d+)?)?$`)
	reItemDetailLine    = regexp.MustCompile(`^(?:цена|стоимость|кол-?во|количество)(?:$|[^\p{L}])`)
	reItemSumDetailLine = regexp.MustCompile(`^сумма(?:\s|$|[:=≡.\-—(])`)
	reItemName          = regexp.MustCompile(`\p{L}{2}`)

	reFuelItem     = regexp.MustCompile(`(?:^|[^\p{L}])(?:бензин\p{L}*|топливо|дизель\p{L}*|дт|[аa][иi][-– ]?(?:80|92|95|98|100)|пропан|метан|суг)(?:$|[^\p{L}\d])`)
	reSupplyItem   = regexp.MustCompile(`(?:^|[^\p{L}])(?:омыв|стеклоомыв|незамерза|антифриз|тосол|жидкость (?:для )?(?:стекол|стекла)|дистиллированная вода|вода дистиллированная)`)
	rePersonalItem = regexp.MustCompile(`(?:^|[^\p{L}])(?:кофе|coffee|капучч?ино|эспрессо|американо|латте|чай|вода|напиток|лимонад|шоколад\p{L}*|батончик|снек\p{L}*|чипсы|хот[ -]?дог|с[эе]ндвичи?|бутерброд|бургер|круассан|пончик|пирожок|мороженое|сигареты)(?:$|[^\p{L}])`)
	reServiceItem  = regexp.MustCompile(`(?:^|[^\p{L}])(?:замен\p{L}*|ремонт\p{L}*|диагностик\p{L}*|техобслуж\p{L}*|техническ\p{L}*\s+обслуж\p{L}*|регламент\p{L}*|сервис\p{L}*|масл\p{L}*|фильтр\p{L}*|колодк\p{L}*|свеч\p{L}*|тормоз\p{L}*|подвеск\p{L}*|двигател\p{L}*|акпп|кпп|запчаст\p{L}*|аккумулятор\p{L}*|амортизатор\p{L}*|стартер\p{L}*|генератор\p{L}*|сцеплен\p{L}*|ремн\p{L}*|щетк\p{L}*\s+стеклоочистител\p{L}*|дворник\p{L}*|стеклоочистител\p{L}*|детейлинг\p{L}*|развал|схожден\p{L}*|балансировк\p{L}*|то(?:[-– ]?\d+)?)(?:$|[^\p{L}\d])`)
	reWashItem     = regexp.MustCompile(`(?:^|[^\p{L}])(?:мойк\p{L}*|автомойк\p{L}*|химчистк\p{L}*|полировк\p{L}*|wash|detailing)(?:$|[^\p{L}])`)
	reParkingItem  = regexp.MustCompile(`(?:^|[^\p{L}])(?:парковк\p{L}*|паркинг\p{L}*|стоянк\p{L}*|транспондер|parking|toll|платн\p{L}*\s+дорог\p{L}*)(?:$|[^\p{L}])`)
)

// An OCR row may contain several product labels but just one amount. Do not
// assign a shared amount to any one of those products.
type productLabels uint8

const (
	fuelLabel productLabels = 1 << iota
	supplyLabel
	personalLabel
	serviceLabel
	washLabel
	parkingLabel
)

func labelsIn(norm string) productLabels {
	var labels productLabels
	if reFuelItem.MatchString(norm) {
		labels |= fuelLabel
	}
	if reSupplyItem.MatchString(norm) {
		labels |= supplyLabel
	}
	if rePersonalItem.MatchString(norm) && !strings.Contains(norm, "дистиллирован") {
		labels |= personalLabel
	}
	return labels
}

func labelsInReceipt(norm string, allowCategories bool) productLabels {
	labels := labelsIn(norm)
	if !allowCategories {
		return labels
	}
	if labels == 0 {
		switch {
		case reWashItem.MatchString(norm):
			labels |= washLabel
		case reParkingItem.MatchString(norm):
			labels |= parkingLabel
		case reServiceItem.MatchString(norm):
			labels |= serviceLabel
		}
	}
	return labels
}

func (labels productLabels) mixed() bool {
	return labels != 0 && labels&(labels-1) != 0
}

// A mismatch or a missing total is useful to reviewers when only part of a
// receipt is legible. Never reconstruct the fiscal total from these rows.
func extractItems(lines []string, total *domain.Kopecks, allowCategories, preserveSingle bool) ([]domain.ReceiptItem, bool) {
	var items []domain.ReceiptItem
	var pending string
	var labels, priced productLabels
	for _, raw := range lines {
		for _, part := range strings.Split(reItemSeparator.ReplaceAllString(raw, "$1\n$2"), "\n") {
			line := strings.Join(strings.Fields(part), " ")
			if line == "" {
				continue
			}
			norm := normalizeForMatch(line)
			if reNotPurchase.MatchString(norm) || (!allowCategories && reServiceWords.MatchString(norm)) {
				return nil, false
			}
			_, _, isTotal := classifyTotalLine(norm)
			itemAmountDetail := pending != "" && reItemSumDetailLine.MatchString(norm)
			itemDetail := reItemDetailLine.MatchString(norm)
			if (isTotal && !itemAmountDetail) || ((isExcludedNonValueLine(norm) || reReceiptInfo.MatchString(norm)) && !itemDetail && !itemAmountDetail) ||
				reDateOrTimeInTail.MatchString(norm) || reCodeOrIDLine.MatchString(norm) {
				pending = ""
				continue
			}

			labels |= labelsInReceipt(norm, allowCategories)
			if len(items) == MaxReceiptItems {
				continue
			}
			var item domain.ReceiptItem
			item, pending = parseItem(line, pending, allowCategories)
			if item.Amount != 0 {
				items = append(items, item)
				priced |= labelsInReceipt(normalizeForMatch(item.Name), allowCategories)
			}
		}
	}
	if labels == 0 {
		return nil, false
	}
	if len(items) == 0 {
		return nil, labels.mixed() || (labels == personalLabel && total != nil)
	}
	if len(items) == 1 {
		matchesTotal := total != nil && items[0].Amount == *total
		if labels.mixed() && matchesTotal {
			return nil, true
		}
		if preserveSingle && !labels.mixed() && (total == nil || matchesTotal) {
			return items, false
		}
		// Preserve simple auto expenses unless the amounts disagree or
		// another label suggests a missing purchase.
		if !labels.mixed() && labels != personalLabel && (total == nil || matchesTotal) {
			return nil, false
		}
	}
	// Without a printed total, a chat message can otherwise look complete
	// even if the last purchase is missing its price.
	return items, total == nil && labels != priced
}

// The pending line lets a product name precede the quantity × unit price
// calculation and its charged line total on the next line.
func parseItem(line, pending string, allowCategories bool) (domain.ReceiptItem, string) {
	line = reSpacedGrade.ReplaceAllString(strings.TrimSuffix(line, "."), "$1-$2")
	if reSignedPrice.MatchString(line) {
		return domain.ReceiptItem{}, ""
	}
	norm := normalizeForMatch(line)
	if reUnitPriceLine.MatchString(norm) || rePricePerUnitLine.MatchString(line) {
		if pending != "" && utf8.RuneCountInString(pending) <= 120 {
			line = pending + " " + line
		}
		return domain.ReceiptItem{}, line
	}
	price := reItemPrice.FindStringSubmatchIndex(line)
	if price == nil || reUnitPrice.MatchString(line[:price[0]]) {
		combine := reItemMath.FindString(line) == line ||
			reItemQuantity.MatchString(line) ||
			reUnitPriceLine.MatchString(norm) ||
			rePricePerUnitLine.MatchString(line) ||
			reItemDetailLine.MatchString(norm)
		if pending != "" && utf8.RuneCountInString(pending) <= 120 && combine {
			line = pending + " " + line
		}
		return domain.ReceiptItem{}, line
	}
	details := strings.TrimRight(line[:price[0]], " :=₽—…")
	name := itemName(details)
	if name == "" || rePriceLine.MatchString(normalizeForMatch(details)) {
		details = strings.TrimSpace(pending + " " + details)
		name = itemName(details)
	}
	amount, ok := parseRublesAmount(line[price[2]:price[3]])
	if !ok || !reItemName.MatchString(name) || utf8.RuneCountInString(name) > 120 {
		return domain.ReceiptItem{}, ""
	}
	item := domain.ReceiptItem{Name: name, Amount: amount}
	switch labelsInReceipt(normalizeForMatch(name), allowCategories) {
	case supplyLabel:
		item.Category = domain.Other
	case personalLabel:
		item.Personal = true
	case fuelLabel:
		item.Category = domain.Fuel
		item.LitersML = fuelVolume(details)
	case serviceLabel:
		item.Category = domain.Service
	case washLabel:
		item.Category = domain.Wash
	case parkingLabel:
		item.Category = domain.Parking
	case 0:
		// Unknown purchases stay unselected for review.
	default:
		return domain.ReceiptItem{}, ""
	}
	return item, ""
}

func itemName(details string) string {
	name := reItemMath.ReplaceAllString(details, "")
	name = reLabeledDetail.ReplaceAllString(name, " ")
	name = reTrailingItemLabel.ReplaceAllString(name, "")
	name = reVolumePrice.ReplaceAllString(name, "")
	name = reItemQuantity.ReplaceAllString(name, "")
	name = reItemNumber.ReplaceAllString(name, "")
	return strings.Trim(name, " :;,.")
}

func fuelVolume(details string) *int64 {
	match := reItemLiters.FindStringSubmatch(details)
	if match == nil {
		return nil
	}
	ml, err := strconv.ParseInt(match[1]+(match[2] + "000")[:3], 10, 64)
	if err != nil || ml <= 0 || ml > 1_000_000 {
		return nil
	}
	return &ml
}
