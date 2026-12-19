package banknotice

import (
	_ "embed"
	"encoding/json"
	"regexp"
	"strings"

	"checkin/server/internal/domain"
)

//go:embed merchants.json
var catalog []byte
var merchants []struct {
	Name     string
	Category domain.Category
	Aliases  []string
}
var separator = regexp.MustCompile(`[^A-ZА-Я0-9]+`)

func init() {
	if err := json.Unmarshal(catalog, &merchants); err != nil {
		panic(err)
	}
}

func MatchMerchant(raw string) (string, domain.Category) {
	label := " " + separator.ReplaceAllString(strings.ReplaceAll(strings.ToUpper(raw), "Ё", "Е"), " ") + " "
	for _, merchant := range merchants {
		for _, alias := range merchant.Aliases {
			if strings.Contains(label, " "+alias+" ") {
				return merchant.Name, merchant.Category
			}
		}
	}
	return "", ""
}
