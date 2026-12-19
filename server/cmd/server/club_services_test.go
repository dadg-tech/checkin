package main

import (
	"strings"
	"testing"
)

func TestParseClubServices(t *testing.T) {
	t.Parallel()
	const service = `{"id":"svc","name":" СТО ","address":"Казань","location":{"latitude":55.8,"longitude":49.1}}`
	for _, empty := range []string{"", "[]"} {
		if got, err := parseClubServices(empty); err != nil || len(got) != 0 {
			t.Fatalf("empty directory: %v, %v", got, err)
		}
	}
	valid := "[" + service + "]"
	if got, err := parseClubServices(valid); err != nil || len(got) != 1 || got[0].Name != "СТО" || got[0].Location.Latitude != 55.8 {
		t.Fatalf("valid directory: %v, %v", got, err)
	}
	for _, invalid := range []string{
		"null", valid + valid, "[" + service + "," + service + "]",
		strings.Replace(valid, "55.8", "-90", 1),
		strings.Replace(valid, "49.1", "181", 1),
		strings.Replace(valid, "49.1", "null", 1),
		strings.Replace(valid, "svc", "../svc", 1),
		strings.Replace(valid, `"id":`, `"telegramId":123,"id":`, 1),
	} {
		if _, err := parseClubServices(invalid); err == nil {
			t.Errorf("accepted %s", invalid)
		}
	}
}
