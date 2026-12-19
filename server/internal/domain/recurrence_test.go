package domain

import (
	"slices"
	"testing"
)

func recurrenceTestLog(id int64, kind ServiceLogKind, title, date string, zones ...ServiceZone) RecurrenceLog {
	return RecurrenceLog{
		ServiceLog: ServiceLog{ID: id, Kind: kind, Title: title, DoneDate: date},
		Zones:      zones,
	}
}

func TestRecurrenceRankingAndEligibility(t *testing.T) {
	t.Parallel()
	input := RecurrenceInput{Subject: "Стук тормозных колодок", Zones: []ServiceZone{"brakes"}, Date: "2026-12-11"}
	logs := []RecurrenceLog{
		recurrenceTestLog(1, LogRepair, "Ремонт педали", "2026-12-10", "brakes"),
		recurrenceTestLog(2, LogService, "Замена колодки", "2026-12-09"),
		recurrenceTestLog(3, LogRepair, "Замена колодки", "2025-12-11", "brakes"),
		recurrenceTestLog(4, LogService, "Промывка", "2026-12-11", "brakes"),
		recurrenceTestLog(5, LogDocument, "Замена колодки", "2026-12-10", "brakes"),
		recurrenceTestLog(6, LogRepair, "Замена колодки", "2025-12-10", "brakes"),
		recurrenceTestLog(7, LogRepair, "Замена колодки", "2026-12-12", "brakes"),
	}
	issues := []CarIssue{{ID: 1, Status: IssueResolved, ResolvedLogID: new(int64(4))}}
	matches := FindRecurrences(input, logs, issues, nil)
	var ids []int64
	for _, match := range matches {
		ids = append(ids, match.LogID)
	}
	if !slices.Equal(ids, []int64{3, 2, 4}) {
		t.Fatalf("unexpected ranking: %+v", matches)
	}
	if matches[0].DaysAgo != 365 || matches[0].MatchedBy != RecurrenceByBoth ||
		matches[1].MatchedBy != RecurrenceBySubject || matches[2].MatchedBy != RecurrenceByZone {
		t.Fatalf("unexpected match details: %+v", matches)
	}
	input.WindowDays = 1
	if got := FindRecurrences(input, logs, nil, nil); len(got) != 1 || got[0].LogID != 1 {
		t.Fatalf("unexpected short-window matches: %+v", got)
	}
}

func TestRecurrenceSubjectMatching(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		note, title string
		want        bool
	}{
		{"Стук, ШУМ, диагностика подвески", "Работы по подвеске", true},
		{"NOISE: bent struts", "REPLACEMENT OF STRUT", true},
		{"Замена ёмкости омывателя", "Ремонт емкости омывателя", true},
		{"Свист ремня ГРМ", "Замена ремня ГРМ", true},
		{"Ошибка датчика парковки", "Замена датчика давления масла", false},
		{"Ошибка датчика давления масла", "Замена датчика давления масла", true},
		{"Ремонт диагностика стук шум работа", "Замена после ремонта: стуки, шумы, работы", false},
		{"Стук справа справа", "Ремонт справа", false},
	} {
		got := FindRecurrences(RecurrenceInput{Subject: tc.note, Date: "2026-12-11"},
			[]RecurrenceLog{recurrenceTestLog(1, LogRepair, tc.title, "2026-11-05")}, nil, nil)
		if (len(got) > 0) != tc.want {
			t.Errorf("%q vs %q: got %+v, want match %t", tc.note, tc.title, got, tc.want)
		}
	}
}

func TestRecurrenceWarrantyAndDistance(t *testing.T) {
	t.Parallel()
	log := recurrenceTestLog(2, LogService, "Ремонт", "2026-11-05")
	log.IssueID, log.ExpenseID, log.OdometerKm, log.Amount = new(int64(4)), new(int64(10)), new(int64(100)), new(Kopecks(850000))
	issues := []CarIssue{{ID: 4, Title: "Отказ генератора", Status: IssueResolved}}
	input := RecurrenceInput{
		Subject: "Генератор шумит", Date: "2026-12-05", Today: "2026-12-11",
		OdometerKm: new(int64(110)), CurrentOdometerKm: new(int64(120)),
	}
	otherLogWarranty := Warranty{WarrantyInput: WarrantyInput{ServiceLogID: new(int64(1)), Title: "Генератор"}, EndDate: "2027-02-01"}
	direct := Warranty{WarrantyInput: WarrantyInput{ExpenseID: log.ExpenseID, Title: "Гарантия СТО"}, EndDate: "2026-12-11", EndKm: new(int64(121))}
	for _, tc := range []struct {
		warranties []Warranty
		want       string
	}{
		{[]Warranty{otherLogWarranty, direct}, "Гарантия СТО"},
		{[]Warranty{direct}, "Гарантия СТО"},
	} {
		got := FindRecurrences(input, []RecurrenceLog{log}, issues, tc.warranties)
		if len(got) != 1 || got[0].ActiveWarranty == nil || got[0].ActiveWarranty.Title != tc.want ||
			got[0].DistanceSinceKm == nil || *got[0].DistanceSinceKm != 10 || got[0].AmountKopecks != log.Amount {
			t.Fatalf("unexpected warranty or distance: %+v", got)
		}
	}
	if got := FindRecurrences(input, []RecurrenceLog{log}, issues, []Warranty{otherLogWarranty}); len(got) != 1 || got[0].ActiveWarranty != nil {
		t.Fatalf("warranty linked to another log must not match: %+v", got)
	}

	input.OdometerKm = new(int64(90))
	for _, warranty := range []Warranty{
		{WarrantyInput: direct.WarrantyInput, EndDate: "2026-12-10"},
		{WarrantyInput: direct.WarrantyInput, EndDate: "2026-12-11", EndKm: new(int64(120))},
		{WarrantyInput: direct.WarrantyInput, EndDate: "2027-01-01", Expired: true},
	} {
		got := FindRecurrences(input, []RecurrenceLog{log}, issues, []Warranty{warranty})
		if len(got) != 1 || got[0].ActiveWarranty != nil || got[0].DistanceSinceKm != nil {
			t.Fatalf("unexpected expired warranty or negative distance: %+v", got)
		}
	}
}
