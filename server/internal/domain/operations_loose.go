package domain

import (
	"regexp"
	"slices"
	"strings"
)

// Loose keys compare a sorted token set. Exact aliases stay authoritative;
// this pass only fires when the written line is the same job with workshop
// noise around it.

var (
	operationBareNumber = regexp.MustCompile(`^\d+$`)
	operationViscosity  = regexp.MustCompile(`^\d+w\d+$`)
	operationViscHead   = regexp.MustCompile(`^\d+w$`)
)

var operationJobVerbs = map[string]bool{
	"замена": true, "установка": true, "регулировка": true, "диагностика": true,
	"развал": true, "сход": true, "компьютерная": true, "ремонт": true, "снятие": true,
}

var operationStopwords = map[string]bool{
	"в": true, "во": true, "на": true, "по": true, "для": true, "из": true, "от": true, "при": true, "к": true, "ко": true,
}

var operationUnits = map[string]bool{
	"шт": true, "штука": true, "штуки": true, "штук": true, "л": true, "литр": true, "литра": true, "литров": true,
	"компл": true, "комплект": true, "комплекта": true, "ед": true,
}

var operationBrands = map[string]bool{
	"ngk": true, "bosch": true, "denso": true, "champion": true, "brisk": true,
	"mann": true, "mahle": true, "knecht": true, "filtron": true, "febi": true,
	"brembo": true, "ate": true, "trw": true, "textar": true, "ferodo": true,
	"mobil": true, "shell": true, "castrol": true, "motul": true, "zic": true,
	"ravenol": true, "elf": true, "total": true, "lukoil": true, "rowe": true,
	"pentosin": true, "sachs": true, "valeo": true, "gates": true, "skf": true,
	"zimmermann": true, "liqui": true, "moly": true, "hella": true, "lemforder": true,
	"ctr": true, "lynx": true,
}

var operationAbbreviations = map[string][]string{
	"тж":           {"тормозной", "жидкости"},
	"ож":           {"охлаждающей", "жидкости"},
	"двс":          {"двигателя"},
	"акб":          {"аккумулятора"},
	"атф":          {"atf"},
	"atf":          {"atf"},
	"пер":          {"передних"},
	"перед":        {"передних"},
	"передн":       {"передних"},
	"зад":          {"задних"},
	"задн":         {"задних"},
	"спереди":      {"передних"},
	"сзади":        {"задних"},
	"салонник":     {"салонного", "фильтра"},
	"салонника":    {"салонного", "фильтра"},
	"воздушник":    {"воздушного", "фильтра"},
	"воздушника":   {"воздушного", "фильтра"},
	"тосол":        {"антифриза"},
	"тосола":       {"антифриза"},
	"тормозуха":    {"тормозной", "жидкости"},
	"тормозухи":    {"тормозной", "жидкости"},
	"микрофильтр":  {"салонного", "фильтра"},
	"микрофильтра": {"салонного", "фильтра"},
}

var operationStems = map[string]string{
	"масла": "масло", "маслу": "масло", "маслом": "масло",
	"моторного": "моторное", "моторных": "моторное", "моторная": "моторное", "моторную": "моторное",
	"фильтра": "фильтр", "фильтром": "фильтр", "фильтров": "фильтр",
	"масляного": "масляный", "масляным": "масляный", "масляные": "масляный", "масляная": "масляный",
	"колодок": "колодки", "колодка": "колодки", "колодку": "колодки", "колодками": "колодки",
	"свечей": "свечи", "свеча": "свечи", "свечу": "свечи", "свечами": "свечи",
	"дисков": "диски", "диска": "диски", "диск": "диски", "дисками": "диски",
	"жидкости": "жидкость", "жидкостью": "жидкость",
	"передних": "передние", "переднего": "передние", "передняя": "передние", "передней": "передние", "переднем": "передние", "переднюю": "передние",
	"задних": "задние", "заднего": "задние", "задняя": "задние", "задней": "задние", "заднем": "задние", "заднюю": "задние",
	"тормозных": "тормозные", "тормозной": "тормозные", "тормозную": "тормозные", "тормозная": "тормозные",
	"воздушного": "воздушный", "воздушные": "воздушный", "воздуха": "воздушный", "воздушная": "воздушный",
	"салонного": "салонный", "салонных": "салонный", "салона": "салонный", "салонная": "салонный",
	"топливного": "топливный", "топлива": "топливный", "топливная": "топливный",
	"охлаждающей": "охлаждающая", "охлаждающую": "охлаждающая", "охлаждающею": "охлаждающая",
	"антифриза": "антифриз", "антифризу": "антифриз",
	"аккумулятора": "аккумулятор", "аккумулятору": "аккумулятор",
	"рычага": "рычаг", "рычагов": "рычаг", "рычаги": "рычаг", "рычагом": "рычаг",
	"сайлентблока": "сайлентблок", "сайлентблоков": "сайлентблок", "сайлентблоки": "сайлентблок", "сайлентблоком": "сайлентблок",
	"цепи": "цепь", "цепью": "цепь",
	"ремня": "ремень", "ремнем": "ремень", "ремнём": "ремень",
	"редуктора": "редуктор", "редукторе": "редуктор", "редуктору": "редуктор",
	"дифференциала": "редуктор", "дифференциал": "редуктор", "дифференциале": "редуктор",
	"замены": "замена", "замену": "замена",
	"установки": "установка", "установку": "установка", "установке": "установка",
	"регулировки": "регулировка", "регулировку": "регулировка",
	"углов": "углы", "угла": "углы",
	"колес": "колеса", "колеса": "колеса", "колёс": "колеса", "колёса": "колеса",
	"схождения": "схождение", "развала": "развал",
	"коробки": "коробка", "коробку": "коробка", "коробке": "коробка",
	"автоматической": "автоматическая", "автоматическую": "автоматическая",
	"механической": "механическая", "механическую": "механическая",
	"подвески": "подвеска", "подвеску": "подвеска",
	"газораспределения": "газораспределения",
	"кондиционера":      "кондиционер",
}

var operationNoise = []string{
	"полная", "полный", "полную", "полного", "оси", "ось",
	"оригинал", "оригинальный", "оригинального", "оригинальная",
	"новый", "новая", "новые", "нового", "новых", "новую",
}

func operationJoiner(key string) bool {
	for _, field := range strings.Fields(key) {
		switch field {
		case "и", "или", "также", "плюс":
			return true
		}
	}
	return false
}

func looseOperationKey(key string) string {
	fields := strings.Fields(key)
	if len(fields) >= 2 && operationBareNumber.MatchString(fields[0]) && operationJobVerbs[fields[1]] {
		fields = fields[1:]
	}
	if len(fields) >= 2 && (fields[0] == "работа" || fields[0] == "услуга" || fields[0] == "работы") {
		fields = fields[1:]
	}
	var expanded []string
	for _, field := range fields {
		if parts, ok := operationAbbreviations[field]; ok {
			expanded = append(expanded, parts...)
			continue
		}
		expanded = append(expanded, field)
	}
	var stemmed []string
	for i := 0; i < len(expanded); i++ {
		token := expanded[i]
		if operationStopwords[token] || operationBrands[token] || operationViscosity.MatchString(token) {
			continue
		}
		if operationViscHead.MatchString(token) {
			if i+1 < len(expanded) && operationBareNumber.MatchString(expanded[i+1]) {
				i++
			}
			continue
		}
		if replacement, ok := operationStems[token]; ok {
			token = replacement
		}
		stemmed = append(stemmed, token)
	}
	discPair := slices.Contains(stemmed, "диски")
	for i, token := range stemmed {
		if discPair && (token == "2" || token == "двух" || token == "две" || token == "пара" || token == "пары" || token == "пару") {
			stemmed[i] = "пара"
		}
	}
	// "4 шт" is a parts quantity. A bare "2" without a unit is a second job and stays.
	// On discs, "2 шт" is already the pair token, so the unit drop leaves "пара".
	var cleaned []string
	for i := 0; i < len(stemmed); i++ {
		token := stemmed[i]
		if operationUnits[token] {
			if len(cleaned) > 0 && operationBareNumber.MatchString(cleaned[len(cleaned)-1]) {
				cleaned = cleaned[:len(cleaned)-1]
			}
			if i+1 < len(stemmed) && operationBareNumber.MatchString(stemmed[i+1]) {
				i++
			}
			continue
		}
		cleaned = append(cleaned, token)
	}
	set := map[string]bool{}
	for _, token := range cleaned {
		if token != "" {
			set[token] = true
		}
	}
	rewriteOperationTokens(set)
	if len(set) == 0 {
		return ""
	}
	out := make([]string, 0, len(set))
	for token := range set {
		out = append(out, token)
	}
	slices.Sort(out)
	return strings.Join(out, " ")
}

func rewriteOperationTokens(set map[string]bool) {
	del := func(keys ...string) {
		for _, key := range keys {
			delete(set, key)
		}
	}
	if set["автоматическая"] && set["коробка"] {
		del("автоматическая", "коробка")
		set["акпп"] = true
	}
	if set["механическая"] && set["коробка"] {
		del("механическая", "коробка")
		set["мкпп"] = true
	}
	if set["воздушный"] && set["фильтр"] {
		del("двигателя", "двс", "моторное")
	}
	if (set["сход"] && set["развал"]) || (set["развал"] && (set["схождение"] || set["развала"])) || set["развалсхождение"] {
		del("сход", "развал", "схождение", "развала", "регулировка", "3d")
		set["развалсхождение"] = true
	}
	if set["углы"] && set["установка"] && set["колеса"] {
		del("углы", "установка", "колеса", "регулировка")
		set["развалсхождение"] = true
	}
	if set["диски"] {
		paired := false
		for _, word := range []string{"двух", "две", "пара", "пары", "пару", "2"} {
			if set[word] {
				del(word)
				paired = true
			}
		}
		if paired {
			set["пара"] = true
		}
	}
	if set["свечи"] {
		del("зажигания")
	}
	if set["рычаг"] || set["сайлентблок"] {
		del("подвеска")
	}
	if set["редуктор"] {
		del("передние", "задние")
	}
	if set["аккумулятор"] && set["установка"] {
		del("установка")
		set["замена"] = true
	}
	if set["кондиционер"] && set["фильтр"] {
		del("кондиционер")
		set["салонный"] = true
	}
	if (set["цепь"] || set["ремень"]) && (set["газораспределения"] || set["грм"]) {
		del("газораспределения")
		set["грм"] = true
	}
	if set["диагностика"] && set["компьютерная"] && !set["подвеска"] {
		del("компьютерная")
		set["двигателя"] = true
	}
	transmission := set["акпп"] || set["мкпп"] || set["редуктор"]
	if set["акпп"] && !set["мкпп"] && !set["редуктор"] && !set["двигателя"] && !set["двс"] {
		if set["масло"] || set["жидкость"] || set["atf"] || set["моторное"] {
			del("масло", "жидкость", "моторное", "atf")
			set["atf"] = true
		}
	}
	if set["масло"] && (set["моторное"] || set["двигателя"] || set["двс"]) && !transmission {
		del("моторное", "двигателя")
		set["двс"] = true
	}
	kind := set["воздушный"] || set["салонный"] || set["топливный"]
	switch {
	case set["фильтр"] && set["масляный"] && !kind:
		del("фильтр", "масляный")
		set["масляныйфильтр"] = true
	case set["фильтр"] && set["масло"] && !kind && !transmission && !set["двс"] && !set["двигателя"] && !set["моторное"]:
		del("фильтр", "масло")
		set["масляныйфильтр"] = true
	}
	for _, word := range operationNoise {
		del(word)
	}
}
