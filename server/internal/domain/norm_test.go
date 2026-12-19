package domain

import "testing"

func TestClassifyExpense(t *testing.T) {
	t.Parallel()
	cases := []struct {
		category Category
		linked   bool
		want     ExpenseCadence
	}{
		{Fuel, false, CadenceRecurring},
		{Wash, false, CadenceRecurring},
		{Parking, false, CadenceRecurring},
		{Insurance, false, CadenceAnnual},
		{Service, false, CadenceEpisodic},
		{Other, false, CadenceEpisodic},
		{Insurance, true, CadenceEpisodic},
		{Fuel, true, CadenceEpisodic},
		{Other, true, CadenceEpisodic},
	}
	for _, tc := range cases {
		if got := ClassifyExpense(tc.category, tc.linked); got != tc.want {
			t.Errorf("ClassifyExpense(%q, %v) = %q, want %q", tc.category, tc.linked, got, tc.want)
		}
	}
}
