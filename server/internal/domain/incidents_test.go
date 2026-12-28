package domain

import (
	"strings"
	"testing"
)

func TestEmergencyChecklistAndIncidentValidation(t *testing.T) {
	t.Parallel()
	for _, kind := range []IncidentType{IncidentAccident, IncidentGlass, IncidentTheft, IncidentVandalism, IncidentWeather, IncidentOther} {
		items := EmergencyChecklist(kind)
		if len(items) < 6 {
			t.Fatalf("%s checklist too short: %d", kind, len(items))
		}
		seen := map[string]bool{}
		for _, item := range items {
			if item.Key == "" || item.Label == "" || seen[item.Key] || item.Done {
				t.Fatalf("%s invalid template item: %+v", kind, item)
			}
			seen[item.Key] = true
		}
	}
	valid := IncidentCaseInput{
		IncidentDate: "2026-12-01",
		IncidentType: IncidentAccident,
		Title:        "  ДТП на перекрёстке  ",
		LocationNote: " Казань ",
		ClaimNumber:  " 42 ",
		Checklist:    []IncidentChecklistItem{{Key: "safety", Done: true}},
	}
	if err := valid.Normalize(); err != nil {
		t.Fatal(err)
	}
	if valid.Title != "ДТП на перекрёстке" || valid.LocationNote != "Казань" || valid.ClaimNumber != "42" ||
		valid.ClaimStatus != ClaimDraft || len(valid.Checklist) != len(EmergencyChecklist(IncidentAccident)) {
		t.Fatalf("normalized = %+v", valid)
	}
	progress := IncidentChecklistStatus(valid.Checklist)
	if progress.Done != 1 || progress.Total != len(valid.Checklist) || !progress.Items[0].Done {
		t.Fatalf("progress = %+v", progress)
	}

	negative := int64(-1)
	tooLarge := int64(10_000_000_001)
	zeroID := int64(0)
	cases := []struct {
		name string
		in   IncidentCaseInput
	}{
		{"date", IncidentCaseInput{IncidentDate: "2026-02-30", IncidentType: IncidentOther, Title: "x"}},
		{"type", IncidentCaseInput{IncidentDate: "2026-02-01", IncidentType: "fire", Title: "x"}},
		{"empty title", IncidentCaseInput{IncidentDate: "2026-02-01", IncidentType: IncidentOther, Title: "   "}},
		{"long title", IncidentCaseInput{IncidentDate: "2026-02-01", IncidentType: IncidentOther, Title: strings.Repeat("a", 161)}},
		{"status", IncidentCaseInput{IncidentDate: "2026-02-01", IncidentType: IncidentOther, Title: "x", ClaimStatus: "unknown"}},
		{"negative damage", IncidentCaseInput{IncidentDate: "2026-02-01", IncidentType: IncidentOther, Title: "x", EstimatedDamageMinor: &negative}},
		{"too large payout", IncidentCaseInput{IncidentDate: "2026-02-01", IncidentType: IncidentOther, Title: "x", PayoutMinor: &tooLarge}},
		{"bad link", IncidentCaseInput{IncidentDate: "2026-02-01", IncidentType: IncidentOther, Title: "x", LinkedExpenseID: &zeroID}},
		{"unknown checklist", IncidentCaseInput{IncidentDate: "2026-02-01", IncidentType: IncidentOther, Title: "x", Checklist: []IncidentChecklistItem{{Key: "made-up", Done: true}}}},
		{"duplicate checklist", IncidentCaseInput{IncidentDate: "2026-02-01", IncidentType: IncidentOther, Title: "x", Checklist: []IncidentChecklistItem{{Key: "safety"}, {Key: "safety"}}}},
	}
	for _, tc := range cases {
		if err := tc.in.Normalize(); err == nil {
			t.Errorf("%s accepted: %+v", tc.name, tc.in)
		}
	}
}
