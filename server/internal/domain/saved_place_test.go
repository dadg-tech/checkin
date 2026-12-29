package domain

import (
	"slices"
	"testing"
)

func TestSavedPlaceDismissedIDsNormalizeAndMerge(t *testing.T) {
	base := SavedPlace{ID: "11111111-1111-4111-8111-111111111111", Name: "Pin", Category: SavedPlaceCategoryService}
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
