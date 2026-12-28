package domain

import "testing"

func TestNormalizeBenchmarkCohort(t *testing.T) {
	t.Parallel()
	cohort, err := NormalizeBenchmarkCohort(" BMW ", "3 Series", "G20", "2020-2024", "B48", "Petrol")
	if err != nil {
		t.Fatal(err)
	}
	if cohort.Make != "bmw" || cohort.Model != "3 series" || cohort.Generation != "g20" ||
		cohort.YearBand != "2020-2024" || cohort.Engine != "b48" || cohort.FuelType != "petrol" ||
		cohort.Key != "bmw|3 series|g20|2020-2024|b48|petrol" {
		t.Fatalf("cohort = %+v", cohort)
	}
	short, err := NormalizeBenchmarkCohort("Lada", "Vesta", "", "2018-2022", "", "petrol")
	if err != nil || short.Key != "lada|vesta||2018-2022||petrol" {
		t.Fatalf("short cohort = %+v, %v", short, err)
	}
	dieselEngine, err := NormalizeBenchmarkCohort("BMW", "3 Series", "", "2020-2024", "diesel", "")
	if err != nil {
		t.Fatal(err)
	}
	dieselFuel, err := NormalizeBenchmarkCohort("BMW", "3 Series", "", "2020-2024", "", "diesel")
	if err != nil {
		t.Fatal(err)
	}
	if dieselEngine.Key == dieselFuel.Key {
		t.Fatalf("distinct cohorts collided: %q", dieselEngine.Key)
	}
	for _, args := range [][6]string{
		{"", "Model", "", "", "", ""},
		{"Make", "", "", "", "", ""},
		{"Make", "Model", "", "", "", "bad/type"},
		{"Make" + string(make([]byte, 61)), "Model", "", "", "", ""},
	} {
		if _, err := NormalizeBenchmarkCohort(args[0], args[1], args[2], args[3], args[4], args[5]); err == nil {
			t.Fatalf("accepted %v", args)
		}
	}
}
