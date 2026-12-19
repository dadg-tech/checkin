package domain

import (
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode"
)

type PartsStoreKind string

const (
	PartsStoreExist       PartsStoreKind = "exist"
	PartsStoreAutodoc     PartsStoreKind = "autodoc"
	PartsStoreEmex        PartsStoreKind = "emex"
	PartsStoreOzon        PartsStoreKind = "ozon"
	PartsStoreWildberries PartsStoreKind = "wildberries"
	PartsStoreGeneric     PartsStoreKind = "generic"
)

type ParsedCartPart struct {
	ID            string         `json:"id"`
	Store         PartsStoreKind `json:"store"`
	Manufacturer  string         `json:"manufacturer"`
	SKU           string         `json:"sku"`
	Name          string         `json:"name"`
	Quantity      int            `json:"quantity"`
	AmountKopecks *Kopecks       `json:"amountKopecks"`
	Zone          ServiceZone    `json:"zone"`
	PurchaseURL   string         `json:"purchaseUrl"`
}

type PartsCartResult struct {
	Store        PartsStoreKind   `json:"store"`
	Items        []ParsedCartPart `json:"items"`
	SkippedLines int              `json:"skippedLines"`
}

var cartStores = []struct {
	store PartsStoreKind
	match *regexp.Regexp
}{
	{PartsStoreExist, regexp.MustCompile(`(?i)(?:^|[\s./])exist(?:\.ru|\s|$)`)},
	{PartsStoreAutodoc, regexp.MustCompile(`(?i)(?:^|[\s./])autodoc(?:\.ru|\s|$)|автодок`)},
	{PartsStoreEmex, regexp.MustCompile(`(?i)(?:^|[\s./])emex(?:\.ru|\s|$)|эмекс`)},
	{PartsStoreOzon, regexp.MustCompile(`(?i)(?:^|[\s./])ozon(?:\.ru|\s|$)|озон`)},
	{PartsStoreWildberries, regexp.MustCompile(`(?i)(?:^|[\s./])(?:wildberries(?:\.ru|\s|$)|wb(?:\.ru|\s|$))|вайлдберриз`)},
}

var cartZones = []struct {
	zone  ServiceZone
	match *regexp.Regexp
}{
	{"brakes", regexp.MustCompile(`тормоз|колодк|суппорт|brake`)},
	{"wheels", regexp.MustCompile(`шин[аы]|покрыш|кол[её]с|шиномонтаж|tyre|tire|wheel`)},
	{"transmission", regexp.MustCompile(`кпп|коробк|трансмис|сцеплен|раздат|вариатор|atf|clutch`)},
	{"electrical", regexp.MustCompile(`аккумулятор|генератор|стартер|предохранител|ламп|катушк|battery`)},
	{"body", regexp.MustCompile(`бампер|кузов|крыл|крыш[аиу]|двер|капот|стекло|дворник|стеклоочистител|зеркало`)},
	{"rear", regexp.MustCompile(`задн|rear`)},
	{"front", regexp.MustCompile(`передн|подвеск|амортизатор|стойк|сайлентблок|рычаг|шаров|рулев|front`)},
}

var (
	cartURL       = regexp.MustCompile(`(?i)https?://[^\s\p{Z}<>|"]+`)
	cartLabel     = regexp.MustCompile(`^(артикул(?: товара| ozon| wb)?|код товара|sku|производитель|бренд|марка|наименование|название|товар|количество|кол-во|цена(?: за шт\.)?|стоимость|сумма|ссылка|url)\s*:`)
	cartMeta      = regexp.MustCompile(`^(?:итого|всего|доставка|самовывоз|к оплате|скидка|промокод|оплачено|оформить заказ|статус|продавец|покупатель|адрес|дата|заказ|корзина|чек|электронный чек|кассовый чек|инн|ндс|фн|фд|фп|vin|вин)(?:$|[\s:№#|])|^(?:артикул|производитель|бренд|наименование|товар|название)[\s|]+.*(?:артикул|производитель|наименование|цена|количество|кол-во)`)
	cartSummary   = regexp.MustCompile(`^(?:сумма (?:заказа|покупки|корзины|товаров|к оплате|со скидкой)|общая (?:сумма|стоимость)|(?:стоимость|цена|сумма) доставки|подытог|промежуточный итог)(?:$|[\s:])`)
	cartHeading   = regexp.MustCompile(`(?i)^(?:(?:интернет-магазин|магазин)\s+)?(?:exist(?:\.ru)?|autodoc(?:\.ru)?|автодок|emex(?:\.ru)?|эмекс|ozon(?:\.ru)?|озон|wildberries(?:\.ru)?|wb(?:\.ru)?|вайлдберриз)(?:\s*[-–—:]\s*|\s+)?(?:корзина|заказ|чек)?$`)
	cartQty       = regexp.MustCompile(`(?i)(?:^|\s)[×xх]?\s*(\d+)\s*(?:шт\.?|ед\.?)(?:\s+|$)`)
	cartTimes     = regexp.MustCompile(`(?i)(?:^|\s)(\d+)\s*[×xх]\s*`)
	cartEndQty    = regexp.MustCompile(`(?i)\s+[×xх]\s*(\d+)$`)
	cartTableQty  = regexp.MustCompile(`(?i)^(\d+)\s*(?:шт\.?|ед\.?)?$`)
	cartDigits    = regexp.MustCompile(`^\d+`)
	cartPrice     = regexp.MustCompile(`(?i)(?:^|\s)((?:\d{1,3}(?: \d{3})+|\d+)(?:[,.]\d{1,2})?)\s*(?:₽|руб(?:\.|лей)?|rub)?$`)
	cartCurrency  = regexp.MustCompile(`(?i)(?:₽|руб(?:\.|лей)?|rub)$`)
	cartVIN       = regexp.MustCompile(`(?i)(?:^|[^a-z0-9])[a-hj-npr-z0-9]{17}(?:$|[^a-z0-9])`)
	cartSKUWord   = regexp.MustCompile(`(?i)^[a-z0-9._/-]+$`)
	cartSKUPrefix = regexp.MustCompile(`^[A-Z]{1,3}$`)
	cartNumber    = regexp.MustCompile(`^\d+$`)
	cartDigit     = regexp.MustCompile(`\d`)
)

func cleanCartText(value string) string {
	return strings.Join(strings.FieldsFunc(value, func(r rune) bool {
		return unicode.IsSpace(r) || unicode.IsControl(r) || r == '\uFEFF'
	}), " ")
}

func limitCartText(value string, size int) string {
	runes := []rune(cleanCartText(value))
	if len(runes) > size {
		runes = runes[:size]
	}
	return strings.TrimSpace(string(runes))
}

func cartSKU(value string) string {
	value = cleanCartText(value)
	if cartVIN.MatchString(value) || cartVIN.MatchString(strings.NewReplacer(" ", "", "-", "").Replace(value)) {
		return ""
	}
	return limitCartText(value, 80)
}

func cartPurchaseURL(value string) string {
	value = strings.TrimRight(value, "),.;")
	if len(value) > 2048 || !strings.HasPrefix(strings.ToLower(value), "https://") || strings.ContainsAny(value, "\\<>") {
		return ""
	}
	parsed, err := url.Parse(value)
	if err != nil || parsed.Hostname() == "" || parsed.User != nil {
		return ""
	}
	if strings.HasSuffix(parsed.Host, ":") {
		return ""
	}
	if port := parsed.Port(); port != "" {
		if number, err := strconv.ParseUint(port, 10, 16); err != nil || number == 0 {
			return ""
		}
	}
	return "https" + value[len("https"):]
}

func cartQuantity(value string) int {
	quantity, err := strconv.Atoi(value)
	if err != nil || quantity <= 0 || quantity > 1_000_000 {
		return 1
	}
	return quantity
}

func cartAmount(value string) *Kopecks {
	match := cartPrice.FindStringSubmatch(value)
	if match == nil || match[0] != value {
		return nil
	}
	amount := strings.ReplaceAll(match[1], " ", "")
	rubles, fraction, _ := strings.Cut(strings.ReplaceAll(amount, ",", "."), ".")
	whole, err := strconv.ParseInt(rubles, 10, 64)
	if err != nil || whole > 90_071_992_547_409 {
		return nil
	}
	cents, _ := strconv.Atoi((fraction + "00")[:2])
	total := Kopecks(whole*100 + int64(cents))
	if total > 9_007_199_254_740_991 {
		return nil
	}
	return &total
}

func cartDraft(name string) ParsedCartPart {
	return ParsedCartPart{Name: name, Quantity: 1}
}

func splitCartName(value string) ParsedCartPart {
	words := strings.Split(value, " ")
	cyrillic := -1
	for i, word := range words {
		if strings.ContainsFunc(word, func(r rune) bool { return r >= 'а' && r <= 'я' || r >= 'А' && r <= 'Я' || r == 'ё' || r == 'Ё' }) {
			cyrillic = i
			break
		}
	}
	for i := 1; i < len(words) && (cyrillic < 0 || i < cyrillic); i++ {
		if !cartSKUWord.MatchString(words[i]) || !cartDigit.MatchString(words[i]) {
			continue
		}
		end := i + 1
		if cyrillic > i {
			end = cyrillic
		}
		if end == len(words) {
			break
		}
		if cyrillic > i && i > 1 && cartNumber.MatchString(words[i]) && cartSKUPrefix.MatchString(words[i-1]) {
			i--
		}
		part := cartDraft(strings.Join(words[end:], " "))
		part.SKU = cartSKU(strings.Join(words[i:end], " "))
		part.Manufacturer = strings.Join(words[:i], " ")
		return part
	}
	return cartDraft(value)
}

type cartColumns struct {
	name, brand, sku, quantity, price int
}

func cartCells(raw string) []string {
	fields := strings.Split(strings.ReplaceAll(raw, "\t", "|"), "|")
	for i := range fields {
		fields[i] = cleanCartText(fields[i])
	}
	return fields
}

func cartHeader(fields []string) (cartColumns, bool) {
	columns := cartColumns{-1, -1, -1, -1, -1}
	for i, field := range fields {
		label := cartLabel.FindStringSubmatch(strings.ToLower(field) + ":")
		if label == nil || len(label[0]) != len(field)+1 {
			continue
		}
		switch key := label[1]; {
		case key == "наименование" || key == "название" || key == "товар":
			columns.name = i
		case strings.HasPrefix(key, "артикул") || key == "код товара" || key == "sku":
			columns.sku = i
		case key == "производитель" || key == "бренд" || key == "марка":
			columns.brand = i
		case key == "количество" || key == "кол-во":
			columns.quantity = i
		case strings.HasPrefix(key, "цена") || key == "стоимость" || key == "сумма":
			columns.price = i
		}
	}
	return columns, columns.name >= 0 && (columns.brand >= 0 || columns.sku >= 0 || columns.quantity >= 0 || columns.price >= 0)
}

func parseCartRow(raw string, columns cartColumns, mapped bool) (ParsedCartPart, bool) {
	fields := cartCells(raw)
	cell := func(index int) string {
		if index >= 0 && index < len(fields) {
			return fields[index]
		}
		return ""
	}
	brand, sku, name := cell(columns.brand), cell(columns.sku), cell(columns.name)
	if len(fields) > 1 && (mapped || brand != "" || sku != "") && strings.ContainsFunc(name, unicode.IsLetter) {
		part := cartDraft(name)
		part.Manufacturer = brand
		part.SKU = cartSKU(sku)
		if qty := cartTableQty.FindStringSubmatch(cell(columns.quantity)); qty != nil {
			part.Quantity = cartQuantity(qty[1])
		}
		part.AmountKopecks = cartAmount(cell(columns.price))
		return part, true
	}

	line := cleanCartText(strings.Join(fields, " "))
	for _, qty := range cartTimes.FindAllStringSubmatchIndex(line, -1) {
		if amount := cartAmount(strings.TrimSpace(line[qty[1]:])); amount != nil {
			part := splitCartName(strings.TrimSpace(line[:qty[0]]))
			part.Quantity = cartQuantity(line[qty[2]:qty[3]])
			part.AmountKopecks = amount
			return part, true
		}
	}
	if qty := cartQty.FindStringSubmatchIndex(line); qty != nil {
		part := splitCartName(strings.TrimSpace(line[:qty[0]]))
		part.Quantity = cartQuantity(line[qty[2]:qty[3]])
		part.AmountKopecks = cartAmount(strings.TrimSpace(line[qty[1]:]))
		return part, true
	}
	if price := cartPrice.FindStringIndex(line); price != nil && (cartCurrency.MatchString(line) || len(fields) > 1) {
		title := strings.TrimSpace(line[:price[0]])
		part := splitCartTitleQuantity(title)
		part.AmountKopecks = cartAmount(strings.TrimSpace(line[price[0]:]))
		return part, true
	}
	part := splitCartTitleQuantity(line)
	return part, cartEndQty.MatchString(line) || len(fields) == 1 && part.SKU != ""
}

func splitCartTitleQuantity(title string) ParsedCartPart {
	if qty := cartEndQty.FindStringSubmatchIndex(title); qty != nil {
		part := splitCartName(strings.TrimSpace(title[:qty[0]]))
		part.Quantity = cartQuantity(title[qty[2]:qty[3]])
		return part
	}
	return splitCartName(title)
}

// ParsePartsCart interprets pasted text without looking up products or URLs.
// An amount is the price shown in the paste, which may be a unit price or a line total.
func ParsePartsCart(input string) PartsCartResult {
	input = strings.NewReplacer("\r\n", "\n", "\r", "\n").Replace(input)
	result := PartsCartResult{Store: PartsStoreGeneric, Items: []ParsedCartPart{}}
	for _, entry := range cartStores {
		if entry.match.MatchString(input) {
			result.Store = entry.store
			break
		}
	}

	current, lines, evidence := cartDraft(""), 0, false
	flush := func() {
		if evidence && strings.ContainsFunc(current.Name, unicode.IsLetter) {
			current.Name = limitCartText(current.Name, 120)
			current.Manufacturer = limitCartText(current.Manufacturer, 80)
			current.ID = strconv.Itoa(len(result.Items) + 1)
			current.Store = result.Store
			current.Zone = "engine"
			for _, entry := range cartZones {
				if entry.match.MatchString(strings.ToLower(current.Name)) {
					current.Zone = entry.zone
					break
				}
			}
			result.Items = append(result.Items, current)
		} else {
			result.SkippedLines += lines
		}
		current, lines, evidence = cartDraft(""), 0, false
	}

	columns, mapped := cartColumns{name: 2, brand: 0, sku: 1, quantity: 3, price: 4}, false
	for _, raw := range strings.Split(input, "\n") {
		line := cleanCartText(raw)
		if line == "" {
			if current.Name == "" {
				flush()
			}
			continue
		}
		if strings.ContainsAny(raw, "|\t") {
			if header, ok := cartHeader(cartCells(raw)); ok {
				flush()
				columns, mapped = header, true
				result.SkippedLines++
				continue
			}
		}
		lower := strings.ToLower(line)
		label := cartLabel.FindStringSubmatch(lower)
		if cartSummary.MatchString(lower) || label == nil && (cartMeta.MatchString(lower) || cartHeading.MatchString(line)) {
			flush()
			result.SkippedLines++
			continue
		}

		rawURL := cartURL.FindString(raw)
		purchaseURL := cartPurchaseURL(rawURL)
		withoutURL := strings.Replace(raw, rawURL, "", 1)
		value := cleanCartText(withoutURL)
		if label != nil {
			_, body, _ := strings.Cut(value, ":")
			body = strings.TrimSpace(body)
			switch key := label[1]; {
			case key == "наименование" || key == "название" || key == "товар":
				if current.Name != "" {
					flush()
				}
				current.Name = body
			case strings.HasPrefix(key, "артикул") || key == "код товара" || key == "sku":
				if current.SKU != "" {
					flush()
				}
				current.SKU = cartSKU(body)
			case key == "производитель" || key == "бренд" || key == "марка":
				if current.Manufacturer != "" {
					flush()
				}
				current.Manufacturer = body
			case key == "количество" || key == "кол-во":
				current.Quantity = cartQuantity(cartDigits.FindString(body))
			case strings.HasPrefix(key, "цена") || key == "стоимость" || key == "сумма":
				current.AmountKopecks = cartAmount(body)
			}
			evidence = true
		} else if value != "" {
			row, ok := parseCartRow(withoutURL, columns, mapped)
			switch {
			case ok && row.Name != "":
				flush()
				current, evidence = row, true
			case ok && current.Name != "":
				if row.AmountKopecks != nil {
					current.AmountKopecks = row.AmountKopecks
				}
				if cartQty.MatchString(value) || cartTimes.MatchString(value) || cartEndQty.MatchString(value) {
					current.Quantity = row.Quantity
				}
				evidence = true
			case !ok:
				if current.Name != "" {
					flush()
				}
				current.Name = value
			}
		}
		if purchaseURL != "" {
			current.PurchaseURL, evidence = purchaseURL, true
		}
		lines++
	}
	flush()
	return result
}
