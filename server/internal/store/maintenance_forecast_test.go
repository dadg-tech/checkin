package store

import (
	"testing"

	"checkin/server/internal/domain"
)

type forecastReading struct {
	date string
	km   int64
}

func recordForecastReadings(t *testing.T, s *CarStore, readings ...forecastReading) {
	t.Helper()
	for _, r := range readings {
		if _, _, err := s.CreateReading(t.Context(), r.km, r.date); err != nil {
			t.Fatalf("record %d km on %s: %v", r.km, r.date, err)
		}
	}
}

func TestMaintenanceMileageForecast(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := openMigratedStore(t)
	const today = "2026-04-01"
	recordForecastReadings(t, s,
		forecastReading{"2025-12-31", 9_800},
		forecastReading{"2026-01-01", 10_000},
		forecastReading{"2026-01-01", 9_900},
		forecastReading{"2026-03-12", 11_600},
		forecastReading{"2026-04-01", 12_700},
		forecastReading{"2026-04-01", 12_600},
	)

	calendarDeadline := "2026-04-02"
	bothKm, mileageOnlyKm, reachedKm, passedKm := int64(12_801), int64(12_821), int64(12_700), int64(12_699)
	tests := []struct {
		title    string
		kind     domain.MaintenanceKind
		dueDate  *string
		dueKm    *int64
		wantDate string
	}{
		{"Both deadlines", domain.MaintenanceService, &calendarDeadline, &bothKm, "2026-04-05"},
		{"Mileage only", domain.MaintenanceService, nil, &mileageOnlyKm, "2026-04-06"},
		{"Calendar only", domain.MaintenanceService, &calendarDeadline, nil, ""},
		{"Document with mileage", domain.MaintenanceDocument, &calendarDeadline, &bothKm, ""},
		{"Mileage reached", domain.MaintenanceService, nil, &reachedKm, ""},
		{"Mileage passed", domain.MaintenanceService, nil, &passedKm, ""},
	}
	wantByID := make(map[int64]string, len(tests))
	var bothID int64
	for _, tc := range tests {
		item := domain.NewMaintenance(tc.kind)
		item.Title, item.DueDate, item.DueOdometerKm = tc.title, tc.dueDate, tc.dueKm
		created, err := s.CreateMaintenance(ctx, item, today)
		if err != nil {
			t.Fatalf("create %s: %v", tc.title, err)
		}
		wantByID[created.ID] = tc.wantDate
		if tc.title == "Both deadlines" {
			bothID = created.ID
		}
	}

	car, items, err := s.Maintenance(ctx, today)
	if err != nil {
		t.Fatal(err)
	}
	if car.OdometerKm != 12_700 || len(items) != len(tests) {
		t.Fatalf("maintenance returned %d km and %d items; want 12700 km and %d items", car.OdometerKm, len(items), len(tests))
	}
	for _, item := range items {
		assertMaintenanceForecastDate(t, item, wantByID[item.ID])
		if item.ID == bothID && (item.DueDate == nil || *item.DueDate != calendarDeadline || item.DaysRemaining == nil || *item.DaysRemaining != 1) {
			t.Fatalf("forecast replaced the actual calendar deadline: %+v", item)
		}
	}

	recordForecastReadings(t, s, forecastReading{"2026-04-02", 12_750})
	car, items, err = s.Maintenance(ctx, today)
	if err != nil {
		t.Fatal(err)
	}
	if car.OdometerKm != 12_750 {
		t.Fatalf("future reading changed snapshot behavior: got %d km, want 12750 km", car.OdometerKm)
	}
	for _, item := range items {
		assertMaintenanceForecastDate(t, item, "")
	}
}

func TestMaintenanceMileageForecastPaceAvailability(t *testing.T) {
	t.Parallel()
	const today = "2026-04-01"
	for _, tc := range []struct {
		name     string
		readings []forecastReading
		wantDate string
	}{
		{name: "no readings"},
		{name: "outside the window", readings: []forecastReading{{"2025-12-31", 10_000}, {today, 11_200}}},
		{name: "same day only", readings: []forecastReading{{today, 10_000}, {today, 11_200}}},
		{name: "unchanged mileage", readings: []forecastReading{{"2026-01-01", 11_200}, {today, 11_200}}},
		{name: "decreasing mileage", readings: []forecastReading{{"2026-01-01", 11_300}, {today, 11_200}}},
		{name: "latest reading before today", readings: []forecastReading{{"2026-01-01", 10_000}, {"2026-03-22", 11_200}}, wantDate: "2026-04-09"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			s := openMigratedStore(t)
			recordForecastReadings(t, s, tc.readings...)
			item := domain.NewMaintenance(domain.MaintenanceService)
			dueKm := int64(11_320)
			item.Title, item.DueOdometerKm = "Scheduled service", &dueKm
			if _, err := s.CreateMaintenance(ctx, item, today); err != nil {
				t.Fatal(err)
			}
			_, items, err := s.Maintenance(ctx, today)
			if err != nil {
				t.Fatal(err)
			}
			if len(items) != 1 {
				t.Fatalf("got %d maintenance items, want 1", len(items))
			}
			assertMaintenanceForecastDate(t, items[0], tc.wantDate)
		})
	}
}

func assertMaintenanceForecastDate(t *testing.T, item domain.MaintenanceItem, want string) {
	t.Helper()
	if item.EstimatedDueDate == nil {
		if want != "" {
			t.Fatalf("%s: estimated due date is null, want %s", item.Title, want)
		}
	} else if *item.EstimatedDueDate != want || want == "" {
		t.Fatalf("%s: estimated due date = %q, want %q (empty means null)", item.Title, *item.EstimatedDueDate, want)
	}
}
