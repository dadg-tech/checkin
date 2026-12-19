package domain

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestMatchMaintenanceItemsUsesSystemAndAxleQualifiers(t *testing.T) {
	t.Parallel()
	items := []MaintenanceItem{
		{ID: 1, Kind: MaintenanceService, Title: "Замена масла в двигателе"},
		{ID: 2, Kind: MaintenanceService, Title: "Замена масла в АКПП"},
		{ID: 3, Kind: MaintenanceService, Title: "Замена передних тормозных колодок"},
		{ID: 4, Kind: MaintenanceService, Title: "Замена задних тормозных колодок"},
	}
	assertMatchedIDs(t, MatchMaintenanceItems(items, IntakeData{Works: []IntakeWorkItem{{Title: "Заменил масло в АКПП"}}}), 2)
	assertMatchedIDs(t, MatchMaintenanceItems(items, IntakeData{Works: []IntakeWorkItem{{Title: "Замена передних тормозных колодок"}}}), 3)
	assertMatchedIDs(t, MatchMaintenanceItems(items, IntakeData{Category: Fuel, Transcript: "Залил 45 литров бензина"}))
}

func TestMatchMaintenanceItemsFindsOilFilterPart(t *testing.T) {
	t.Parallel()
	items := []MaintenanceItem{
		{ID: 1, Kind: MaintenanceService, Title: "Замена масла в двигателе"},
		{ID: 2, Kind: MaintenanceService, Title: "Замена масляного фильтра"},
	}
	assertMatchedIDs(t, MatchMaintenanceItems(items, IntakeData{Parts: []IntakePartItem{{Name: "Фильтр масляный"}}}), 2)
}

func TestMatchMaintenanceItemsSkipsNegatedWork(t *testing.T) {
	t.Parallel()
	items := []MaintenanceItem{
		{ID: 1, Kind: MaintenanceService, Title: "Замена масла в двигателе"},
		{ID: 2, Kind: MaintenanceService, Title: "Замена масляного фильтра"},
	}
	assertMatchedIDs(t, MatchMaintenanceItems(items, IntakeData{
		Transcript: "Замена масла в двигателе 5000, масляный фильтр не менял",
	}), 1)
}

func TestBuildIntakeCommentSeparatesWorksAndParts(t *testing.T) {
	t.Parallel()
	comment := BuildIntakeComment(IntakeData{
		Works:   []IntakeWorkItem{{Title: "Замена масла"}},
		Parts:   []IntakePartItem{{Name: "Масляный фильтр"}},
		Comment: strings.Repeat("д", 600),
	})
	if !strings.HasPrefix(comment, "Работы: Замена масла; Запчасти: Масляный фильтр; ") || utf8.RuneCountInString(comment) != 500 {
		t.Fatalf("comment length or structure is invalid: %q", comment)
	}
}

func assertMatchedIDs(t *testing.T, items []MaintenanceItem, expected ...int64) {
	t.Helper()
	if len(items) != len(expected) {
		t.Fatalf("matched items = %+v, expected IDs %v", items, expected)
	}
	for i, id := range expected {
		if items[i].ID != id {
			t.Fatalf("matched items = %+v, expected IDs %v", items, expected)
		}
	}
}
