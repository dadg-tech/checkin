package domain

import (
	"slices"
	"testing"
)

func TestSavedPlaceDismissedIDsNormalizeAndMerge(t *testing.T) {
	base := SavedPlace{ID: "11111111-1111-4111-8111-111111111111", Name: "Pin", Address: "Main St", Category: SavedPlaceCategoryService}
	local := []SavedPlace{base}
	local[0].ExpenseIDs = []int64{3}
	local[0].ServiceLogIDs = []int64{10}
	local[0].DismissedExpenseIDs = []int64{9, 3, 7, 7}
	local[0].DismissedServiceLogIDs = []int64{10, 11, 11}
	if err := ValidateSavedPlaces(local); err != nil {
		t.Fatal(err)
	}
	NormalizeSavedPlaceIDs(local)
	if !slices.Equal(local[0].DismissedExpenseIDs, []int64{7, 9}) ||
		!slices.Equal(local[0].DismissedServiceLogIDs, []int64{11}) {
		t.Fatalf("normalized dismissals = %+v", local[0])
	}
	linked := []SavedPlace{local[0]}
	linked[0].DismissedExpenseIDs = nil
	linked[0].DismissedServiceLogIDs = nil
	merged, conflicts := MergeSavedPlaces(linked, local, linked)
	if len(conflicts) != 0 || len(merged) != 1 || !savedPlaceEqual(merged[0], local[0]) {
		t.Fatalf("dismissal-only merge = %+v, conflicts = %+v", merged, conflicts)
	}
	current := []SavedPlace{linked[0]}
	current[0].Note = "Changed on another device"
	merged, conflicts = MergeSavedPlaces(linked, local, current)
	if len(conflicts) != 1 || conflicts[0].Reason != "edited_both" ||
		conflicts[0].Local == nil || !savedPlaceEqual(*conflicts[0].Local, local[0]) ||
		len(merged) != 1 || !savedPlaceEqual(merged[0], current[0]) {
		t.Fatalf("dismissal conflict = %+v, merged = %+v", conflicts, merged)
	}

	for _, invalidIDs := range [][]int64{{0}, make([]int64, 501)} {
		invalid := []SavedPlace{base}
		invalid[0].DismissedServiceLogIDs = invalidIDs
		if err := ValidateSavedPlaces(invalid); err == nil {
			t.Fatalf("accepted invalid dismissed IDs of length %d", len(invalidIDs))
		}
	}
}

func TestSavedPlaceMergeConflictsOnCrossPinLinks(t *testing.T) {
	first := SavedPlace{ID: "first", Name: "First"}
	second := SavedPlace{ID: "second", Name: "Second"}
	for _, existing := range []bool{true, false} {
		name := "new client pin"
		if existing {
			name = "existing client pin"
		}
		t.Run(name, func(t *testing.T) {
			base, current := []SavedPlace{second}, []SavedPlace{second}
			current[0].ExpenseIDs = []int64{42}
			current[0].ServiceLogIDs = []int64{7}
			if existing {
				// Check ownership even when the client pin is first in merge order.
				base = append([]SavedPlace{first}, base...)
				current = append([]SavedPlace{first}, current...)
			}
			client := first
			client.ExpenseIDs = []int64{42, 7}
			client.ServiceLogIDs = []int64{7, 42}
			merged, conflicts := MergeSavedPlaces(base, []SavedPlace{client, second}, current)
			if err := ValidateSavedPlaceLinks(merged, nil); err != nil {
				t.Fatal(err)
			}
			clientIndex := 1
			if existing {
				clientIndex = 0
			}
			if len(merged) != 2 ||
				!slices.Equal(merged[clientIndex].ExpenseIDs, []int64{7}) ||
				!slices.Equal(merged[clientIndex].ServiceLogIDs, []int64{42}) ||
				!slices.Equal(merged[1-clientIndex].ExpenseIDs, []int64{42}) ||
				!slices.Equal(merged[1-clientIndex].ServiceLogIDs, []int64{7}) {
				t.Fatalf("merged = %+v", merged)
			}
			if len(conflicts) != 1 || conflicts[0].ID != first.ID || conflicts[0].Local == nil ||
				!savedPlaceEqual(*conflicts[0].Local, client) || (conflicts[0].Server != nil) != existing {
				t.Fatalf("conflicts = %+v", conflicts)
			}
			if existing && !savedPlaceEqual(*conflicts[0].Server, first) {
				t.Fatalf("server pin = %+v", conflicts[0].Server)
			}
		})
	}
}
