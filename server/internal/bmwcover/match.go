package bmwcover

import (
	"regexp"
	"strconv"
	"strings"
)

type Result struct {
	CatalogID string
	BodyCode  string
}

var (
	bmwManufacturers = map[string]struct{}{
		"WBA": {}, "WBS": {}, "WBX": {}, "WBY": {}, "WB5": {},
		"X4X": {}, "3MW": {}, "4US": {}, "5UM": {}, "5UX": {}, "5YM": {},
	}
	chassisToken = regexp.MustCompile(`\b(e46|e90|e91|e92|e93|f30|f31|g20|g21|e39|e60|e61|f10|f11|f90|g90|g30|g31|g60|g61|e83|f25|g01|e53|e70|f15|g05|e71|f16|g06|f80)\b`)
	yearToken    = regexp.MustCompile(`\b(19[8-9][0-9]|20[0-2][0-9])\b`)
	seriesWord   = regexp.MustCompile(`(?:^|[^\pL\pN])([35])\s*(series|серия)(?:$|[^\pL\pN])`)
	model3       = regexp.MustCompile(`\b3(?:1[6-8]|2[0-8]|3[0-5]|40)[a-z]*\b`)
	model5       = regexp.MustCompile(`\b5(?:1[89]|2[0-8]|3[0-5]|4[0-5]|50)[a-z]*\b`)
	wordX3       = regexp.MustCompile(`\bx3\b`)
	wordX5       = regexp.MustCompile(`\bx5\b`)
	wordX6       = regexp.MustCompile(`\bx6\b`)
	wordM3       = regexp.MustCompile(`\bm3\b`)
	wordM340     = regexp.MustCompile(`\bm340`)
	wordM5       = regexp.MustCompile(`\bm5\b`)
	wordM550     = regexp.MustCompile(`\bm550`)
)

// Chassis codes that share one pilot cover. F90/G90 are M5 generations drawn as the base 5 Series.
var chassisCatalog = map[string]string{
	"E46": "3__3-series__e46",
	"E90": "3__3-series__e90-e91-e92-e93",
	"E91": "3__3-series__e90-e91-e92-e93",
	"E92": "3__3-series__e90-e91-e92-e93",
	"E93": "3__3-series__e90-e91-e92-e93",
	"F30": "3__3-series__f30-f31",
	"F31": "3__3-series__f30-f31",
	"G20": "3__3-series__g20-g21",
	"G21": "3__3-series__g20-g21",
	"E39": "5__5-series__e39",
	"E60": "5__5-series__e60-e61",
	"E61": "5__5-series__e60-e61",
	"F10": "5__5-series__f10-f11",
	"F11": "5__5-series__f10-f11",
	"F90": "5__5-series__g30-g31",
	"G30": "5__5-series__g30-g31",
	"G31": "5__5-series__g30-g31",
	"G60": "5__5-series__g60-g61",
	"G61": "5__5-series__g60-g61",
	"G90": "5__5-series__g60-g61",
	"E83": "x__x3__e83",
	"F25": "x__x3__f25",
	"G01": "x__x3__g01",
	"E53": "x__x5__e53",
	"E70": "x__x5__e70",
	"F15": "x__x5__f15",
	"G05": "x__x5__g05",
	"E71": "x__x6__e71",
	"F16": "x__x6__f16",
	"G06": "x__x6__g06",
	"F80": "m__m3__f80",
}

// Interior years only. A year that belongs to two generations is left unmatched.
var familySpans = map[string][][2]int{
	"3":  {{1998, 2004}, {2007, 2011}, {2013, 2018}, {2020, 2026}},
	"5":  {{1996, 2002}, {2004, 2009}, {2011, 2016}, {2018, 2022}, {2024, 2026}},
	"x3": {{2003, 2009}, {2011, 2016}, {2018, 2024}},
	"x5": {{1999, 2005}, {2007, 2012}, {2014, 2017}, {2019, 2026}},
	"x6": {{2008, 2013}, {2015, 2018}, {2020, 2026}},
	"m3": {{2014, 2018}},
	"m5": {{2005, 2010}, {2011, 2016}, {2017, 2023}, {2024, 2026}},
}

var familySpanIDs = map[string][]string{
	"3":  {"3__3-series__e46", "3__3-series__e90-e91-e92-e93", "3__3-series__f30-f31", "3__3-series__g20-g21"},
	"5":  {"5__5-series__e39", "5__5-series__e60-e61", "5__5-series__f10-f11", "5__5-series__g30-g31", "5__5-series__g60-g61"},
	"x3": {"x__x3__e83", "x__x3__f25", "x__x3__g01"},
	"x5": {"x__x5__e53", "x__x5__e70", "x__x5__f15", "x__x5__g05"},
	"x6": {"x__x6__e71", "x__x6__f16", "x__x6__g06"},
	"m3": {"m__m3__f80"},
	"m5": {"5__5-series__e60-e61", "5__5-series__f10-f11", "5__5-series__g30-g31", "5__5-series__g60-g61"},
}

func Match(vin, name, spec string) Result {
	if chassis, recognized := LookupVIN(vin); recognized {
		if id, ok := chassisCatalog[chassis]; ok {
			return resultFor(id)
		}
		return Result{CatalogID: DefaultID}
	}
	return matchText(name + " " + spec)
}

func LookupVIN(vin string) (string, bool) {
	vin = strings.ToUpper(strings.TrimSpace(vin))
	if len(vin) != 17 {
		return "", false
	}
	for _, r := range vin {
		if r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' {
			if r == 'I' || r == 'O' || r == 'Q' {
				return "", false
			}
			continue
		}
		return "", false
	}
	if _, ok := bmwManufacturers[vin[:3]]; !ok {
		return "", false
	}
	table := vinChassisMap()
	if chassis, ok := table[vin[:7]]; ok {
		return chassis, true
	}
	if chassis, ok := table[vin[3:7]]; ok {
		return chassis, true
	}
	return "", false
}

func matchText(raw string) Result {
	text := fold(raw)
	if id, ambiguous := tokenCatalog(text); ambiguous {
		return Result{CatalogID: DefaultID}
	} else if id != "" {
		return resultFor(id)
	}
	family := familyOf(text)
	year, years := oneYear(text)
	if family == "" || years != 1 {
		return Result{CatalogID: DefaultID}
	}
	spans := familySpans[family]
	ids := familySpanIDs[family]
	for i, span := range spans {
		if year >= span[0] && year <= span[1] {
			return resultFor(ids[i])
		}
	}
	return Result{CatalogID: DefaultID}
}

func tokenCatalog(text string) (string, bool) {
	seen := ""
	for _, token := range chassisToken.FindAllString(text, -1) {
		id := chassisCatalog[strings.ToUpper(token)]
		if id == "" {
			continue
		}
		if seen == "" {
			seen = id
			continue
		}
		if seen != id {
			return "", true
		}
	}
	return seen, false
}

func familyOf(text string) string {
	var found []string
	add := func(ok bool, name string) {
		if ok {
			found = append(found, name)
		}
	}
	add(wordX3.MatchString(text), "x3")
	add(wordX5.MatchString(text), "x5")
	add(wordX6.MatchString(text), "x6")
	add(wordM3.MatchString(text) && !wordM340.MatchString(text), "m3")
	add(wordM5.MatchString(text) && !wordM550.MatchString(text), "m5")
	series3 := seriesWord.MatchString(text) && seriesWord.FindStringSubmatch(text)[1] == "3" || model3.MatchString(text) || wordM340.MatchString(text)
	series5 := false
	if match := seriesWord.FindStringSubmatch(text); match != nil && match[1] == "5" || model5.MatchString(text) || wordM550.MatchString(text) {
		series5 = true
	}
	if !wordM3.MatchString(text) || wordM340.MatchString(text) {
		add(series3, "3")
	}
	if !wordM5.MatchString(text) || wordM550.MatchString(text) {
		add(series5, "5")
	}
	if len(found) != 1 {
		return ""
	}
	return found[0]
}

func oneYear(text string) (int, int) {
	matches := yearToken.FindAllString(text, -1)
	if len(matches) == 0 {
		return 0, 0
	}
	year, _ := strconv.Atoi(matches[0])
	for _, item := range matches[1:] {
		next, _ := strconv.Atoi(item)
		if next != year {
			return 0, len(matches)
		}
	}
	return year, 1
}

func resultFor(id string) Result {
	for _, body := range pilotBodies() {
		if body.ID == id {
			return Result{CatalogID: id, BodyCode: body.Code}
		}
	}
	return Result{CatalogID: DefaultID}
}

func fold(value string) string {
	value = strings.ToLower(value)
	return strings.NewReplacer(
		"х", "x",
		"ё", "е",
		"-", " ",
		"/", " ",
		"_", " ",
	).Replace(value)
}
