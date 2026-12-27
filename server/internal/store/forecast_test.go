package store

import (
	"encoding/json"
	"os"
	"reflect"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestForecastMatchesWebAndMonthlyReport(t *testing.T) {
	t.Parallel()
	data, err := os.ReadFile("../../../shared/forecast.fixture.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Readings []domain.Reading
		Items    []domain.MaintenanceItem
		Expected domain.Forecast
	}
	if err := json.Unmarshal(data, &fixture); err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 123456789)
	if _, err := db.UpdateNotifications(ctx, car.scope.UserID, domain.NotificationSettingsPatch{MonthlyReport: new(true)}); err != nil {
		t.Fatal(err)
	}
	today := fixture.Expected.AsOf
	now, err := time.Parse(time.DateOnly, today)
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range fixture.Readings {
		recordForecastReadings(t, car, forecastReading{r.RecordedDate, r.OdometerKm})
	}
	for _, item := range fixture.Items {
		item.Kind = domain.MaintenanceService
		created, err := car.CreateMaintenance(ctx, item, today)
		if err != nil {
			t.Fatal(err)
		}
		if item.LastAmountKopecks != nil {
			insertLinkedLog(t, car, &created.ID, "2027-01-29", item.LastAmountKopecks)
		}
	}
	summary, err := car.summary(ctx, today[:7], domain.SummaryMonth, now)
	if err != nil {
		t.Fatal(err)
	}
	report, err := car.ClaimMonthlyReport(ctx, now)
	if err != nil || report == nil {
		t.Fatalf("report = %+v, %v", report, err)
	}
	if !reflect.DeepEqual(summary.Forecast, &fixture.Expected) || !reflect.DeepEqual(report.Forecast, fixture.Expected) {
		t.Fatalf("summary = %+v, report = %+v, want %+v", summary.Forecast, report.Forecast, fixture.Expected)
	}
}
