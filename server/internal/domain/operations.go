package domain

import (
	_ "embed"
	"encoding/json"
	"maps"
	"regexp"
	"slices"
	"strings"
)

// The Mini App imports this same catalogue. Match complete labels only:
// an extra axle, a gearbox or an additional job changes the comparison.
//
//go:embed operations.json
var operationCatalog []byte

var operationTitles = map[string]string{}
var operationCodes = map[string]string{}
var operationLoose = map[string]string{}
var operationSeparator = regexp.MustCompile(`[^\p{L}\d]+`)

func operationKey(title string) string {
	name := strings.ReplaceAll(strings.ToLower(title), "ё", "е")
	name = strings.ReplaceAll(name, "+", " плюс ")
	return strings.TrimSpace(operationSeparator.ReplaceAllString(name, " "))
}

func init() {
	var entries []struct {
		Code, Title string
		Aliases     []string
	}
	if err := json.Unmarshal(operationCatalog, &entries); err != nil {
		panic(err)
	}
	for _, entry := range entries {
		if entry.Code == "" || entry.Title == "" || operationTitles[entry.Code] != "" {
			panic("invalid service operation: " + entry.Code)
		}
		operationTitles[entry.Code] = entry.Title
		for _, name := range append(entry.Aliases, entry.Title) {
			key := operationKey(name)
			if key == "" || operationCodes[key] != "" {
				panic("ambiguous service operation: " + name)
			}
			operationCodes[key] = entry.Code
			if operationJoiner(key) {
				continue
			}
			loose := looseOperationKey(key)
			if loose == "" {
				continue
			}
			if prev := operationLoose[loose]; prev != "" && prev != entry.Code {
				panic("ambiguous loose operation: " + name + " (" + prev + " / " + entry.Code + ")")
			}
			operationLoose[loose] = entry.Code
		}
	}
}

func Operations() []string { return slices.Sorted(maps.Keys(operationTitles)) }

func OperationTitle(code string) string { return operationTitles[code] }

// A scope is only known when the writer says so. "Без колодок" describes
// the job, not whether the discs themselves are included in the price.
// Loose matching accepts workshop word order, abbreviations and noise
// (brand, viscosity, quantity). A second job, the other axle or another
// fluid still fails the match.
func MatchOperation(title string) (code string, withMaterials *bool) {
	key := operationKey(title)
	for _, suffix := range []string{" с материалами", " работа и материалы", " без материалов", " только работа"} {
		if name, ok := strings.CutSuffix(key, suffix); ok {
			if code := operationLookup(name); code != "" {
				return code, new(suffix == " с материалами" || suffix == " работа и материалы")
			}
		}
	}
	return operationLookup(key), nil
}

func operationLookup(key string) string {
	if code := operationCodes[key]; code != "" {
		return code
	}
	if operationJoiner(key) {
		return ""
	}
	return operationLoose[looseOperationKey(key)]
}

func SuggestOperation(title string) string {
	code, _ := MatchOperation(title)
	return code
}

var withoutPads = regexp.MustCompile("без (замены )?(тормозных )?колодок")

func IncludesBrakePads(title string) bool {
	name := withoutPads.ReplaceAllString(operationKey(title), "")
	return strings.Contains(name, "колодк") || strings.Contains(name, "колодок")
}
