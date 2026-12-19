package domain

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
)

type EstimateMarkupFlag struct {
	Code     string `json:"code"`
	Severity string `json:"severity"`
	Line     int    `json:"line"`
	Message  string `json:"message"`
	Question string `json:"question"`
}

type markupRow struct {
	EstimateRow
	label            string
	part, side, axle int
}

var (
	markupGuardExcluded  = regexp.MustCompile(` без (?:снятия|установки|демонтажа|монтажа) `)
	markupTightUnits     = regexp.MustCompile(`(\d)(шт)`)
	markupWords          = regexp.MustCompile(`\d+[.,]\d+|[\p{L}\d]+|\+`)
	markupGuard          = regexp.MustCompile(` защит[ауы] `)
	markupEngineGuard    = regexp.MustCompile(` (?:картера|двигателя|поддона) `)
	markupGuardLocations = []*regexp.Regexp{
		regexp.MustCompile(` кпп `), regexp.MustCompile(` акпп `),
		regexp.MustCompile(` раздат(?:к\p{L}*|очн\p{L}*(?: коробк\p{L}*)?) `),
		regexp.MustCompile(` топливн\p{L}* бак\p{L}* `),
	}
	markupRemoval     = regexp.MustCompile(` (?:снятие|установка|демонтаж|монтаж) `)
	markupConsumables = regexp.MustCompile(`^ (?:расходные материалы|расходники|вспомогательные материалы)(?: (?:сто|сервиса|общие))? $`)
	markupParts       = []*regexp.Regexp{
		regexp.MustCompile(` амортизатор(?:а|ы|ов)? `), regexp.MustCompile(` стойк[аи] стабилизатора `),
		regexp.MustCompile(` (?:тормозн(?:ой|ого|ые|ых) диск(?:а|и|ов)?|диск(?:а|и|ов)? тормозн(?:ой|ого|ые|ых)) `),
		regexp.MustCompile(` подшипник(?:а|и|ов)? ступиц[ыи] `), regexp.MustCompile(` ступиц[аыу] `),
		regexp.MustCompile(` пружин[ауы] `), regexp.MustCompile(` рычаг(?:а|и|ов)? `),
		regexp.MustCompile(` шаров(?:ая|ой|ую|ые|ых)(?: опор[ауы]?)? `),
	}
	markupPlural          = regexp.MustCompile(` (?:амортизатор(?:ы|ов)|стойки|диски|дисков|подшипник(?:и|ов)|рычаг(?:и|ов)|шаровые|шаровых) `)
	markupAmbiguousPlural = regexp.MustCompile(` (?:ступицы|пружины) `)
	markupExcludedPart    = regexp.MustCompile(` (?:диагностика|проверка|регулировка|ремонт|пыльник\p{L}*|опор[ауы] (?:\p{L}+ ){0,3}амортизатор\p{L}*|опорн\p{L}* подшипник\p{L}*|крепеж|болт\p{L}*|втулк\p{L}*|сайлентблок\p{L}*) `)
	markupGroup           = regexp.MustCompile(` (?:пар[ауы]|комплект\p{L}*|набор\p{L}*|об[ае]|обеих) `)
	markupUnits           = regexp.MustCompile(` (\d+(?:[.,]\d+)?) (?:шт|штук\p{L}*|ед) `)
	markupLabor           = regexp.MustCompile(` (?:замена|установка|ремонт|обслуживание|снятие|работ[аы]) `)
	markupBundle          = regexp.MustCompile(` (?:с (?:материалами|запчастями|деталями)|(?:и|\+) (?:материалы|запчасти|детали)|под ключ) `)
	markupExcludedBundle  = regexp.MustCompile(` (?:\d+(?:[.,]\d+)? (?:руб )?\+ (?:материалы|запчасти|детали)|без (?:материалов|запчастей|деталей)|(?:материалы|запчасти|детали) отдельно) `)
	markupLeft            = regexp.MustCompile(` (?:лев\p{L}*|слева) `)
	markupRight           = regexp.MustCompile(` (?:прав\p{L}*|справа) `)
	markupFront           = regexp.MustCompile(` (?:передн\p{L}*|спереди) `)
	markupRear            = regexp.MustCompile(` (?:задн\p{L}*|сзади) `)
)

func markupLocation(label string, first, second *regexp.Regexp) int {
	a, b := first.MatchString(label), second.MatchString(label)
	if a == b {
		return 0
	}
	if a {
		return 1
	}
	return 2
}

func markupDescribe(row EstimateRow) markupRow {
	name := strings.ReplaceAll(strings.ToLower(row.Name), "ё", "е")
	name = markupTightUnits.ReplaceAllString(name, "$1 $2")
	label := " " + strings.Join(markupWords.FindAllString(name, -1), " ") + " "
	if count := markupUnits.FindStringSubmatch(label); row.quantityMilli == 0 && count != nil {
		quantity, ok := positiveUnits(count[1], 3)
		row.quantityMilli = -1
		if ok {
			row.quantityMilli = quantity
		}
	}
	return markupRow{
		EstimateRow: row, label: label, side: markupLocation(label, markupLeft, markupRight),
		axle: markupLocation(label, markupFront, markupRear),
		part: slices.IndexFunc(markupParts, func(pattern *regexp.Regexp) bool { return pattern.MatchString(label) }),
	}
}

func markupGuardLocation(row markupRow) int {
	if !markupGuard.MatchString(row.label) || !markupRemoval.MatchString(row.label) || markupGuardExcluded.MatchString(row.label) {
		return 0
	}
	for i, pattern := range markupGuardLocations {
		if pattern.MatchString(row.label) {
			return i + 2
		}
	}
	if row.axle != 0 || markupEngineGuard.MatchString(row.label) {
		return 1
	}
	return 0
}

func markupSinglePart(row markupRow, rows []markupRow, index int, _ Kopecks) bool {
	if row.part < 0 || markupExcludedPart.MatchString(row.label) || markupGroup.MatchString(row.label) || markupLabor.MatchString(row.label) {
		return false
	}
	if row.quantityMilli != 0 && row.quantityMilli != 1000 ||
		row.quantityMilli == 0 && (markupPlural.MatchString(row.label) || markupAmbiguousPlural.MatchString(row.label)) {
		return false
	}
	for i, other := range rows {
		if i != index && row.part == other.part && !markupExcludedPart.MatchString(other.label) &&
			(!markupLabor.MatchString(other.label) || markupBundle.MatchString(other.label)) &&
			(row.axle == 0 || other.axle == 0 || row.axle == other.axle) &&
			(row.side == 0 || other.side == 0 || row.side != other.side) {
			return false
		}
	}
	return true
}

var markupRules = []struct {
	code, severity, message, question string
	matches                           func(markupRow, []markupRow, int, Kopecks) bool
}{
	{
		"duplicate_guard_removal", "warn", "Снятие или установка защиты уже встречается в смете.",
		"Зачем снятие и установка защиты вынесены в несколько строк?",
		func(row markupRow, rows []markupRow, index int, _ Kopecks) bool {
			location := markupGuardLocation(row)
			return location != 0 && slices.ContainsFunc(rows[:index], func(other markupRow) bool {
				return location == markupGuardLocation(other) && (row.axle == 0 || other.axle == 0 || row.axle == other.axle)
			})
		},
	},
	{
		"unitemized_consumables", "warn", "Расходные материалы указаны общей суммой.",
		"Какие расходники включены, в каком количестве и по какой цене?",
		func(row markupRow, _ []markupRow, _ int, total Kopecks) bool {
			return markupConsumables.MatchString(row.label) &&
				(row.Amount >= 150_000 || total > 0 && row.Amount*20 >= total)
		},
	},
	{
		"single_paired_part", "info", "Указана одна деталь. Стоит уточнить состояние второй стороны.",
		"Почему указана одна деталь? Проверили ли вторую сторону на этой оси?", markupSinglePart,
	},
	{
		"bundled_labor_and_parts", "info", "Работа и материалы указаны одной суммой.",
		"Сколько стоят работа и детали отдельно по этой позиции?",
		func(row markupRow, _ []markupRow, _ int, _ Kopecks) bool {
			return markupLabor.MatchString(row.label) && markupBundle.MatchString(row.label) && !markupExcludedBundle.MatchString(row.label)
		},
	},
}

func EstimateMarkupFlags(estimate Estimate) []EstimateMarkupFlag {
	total := estimate.Total
	if estimate.Quoted != nil {
		total = *estimate.Quoted
	}
	rows := make([]markupRow, 0, len(estimate.Rows))
	for _, row := range estimate.Rows {
		if row.Amount > 0 {
			rows = append(rows, markupDescribe(row))
		}
	}
	var flags []EstimateMarkupFlag
	for index, row := range rows {
		for _, rule := range markupRules {
			if rule.matches(row, rows, index, total) {
				flags = append(flags, EstimateMarkupFlag{
					Code: rule.code, Severity: rule.severity, Line: row.Line, Message: rule.message,
					Question: fmt.Sprintf("Строка %d. %s", row.Line, rule.question),
				})
			}
		}
	}
	return flags
}
