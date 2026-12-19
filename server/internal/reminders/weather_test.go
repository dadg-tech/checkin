package reminders

import (
	"context"
	"slices"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/weather"
)

type fixedWeather struct{ min []*float64 }

func (f fixedWeather) Forecast(code string, now time.Time) weather.Daily {
	city, _ := weather.Lookup(code)
	now = city.LocalTime(now)
	daily := weather.Daily{Min: f.min}
	for i := range f.min {
		daily.Dates = append(daily.Dates, now.AddDate(0, 0, i).Format(time.DateOnly))
	}
	return daily
}

func TestWeatherForecastRules(t *testing.T) {
	for _, tc := range []struct {
		name, date string
		min        []*float64
		want       []string
		gap        bool
	}{
		{"dip", "2026-11-01", []*float64{new(6.0), new(-15.0), new(6.0)}, nil, false},
		{"cooling", "2026-09-01", []*float64{new(5.0), new(4.0), new(5.0)}, []string{domain.ColdTires}, false},
		{"missing day", "2026-09-01", []*float64{new(5.0), nil, new(4.0), new(5.0)}, nil, false},
		{"date gap", "2026-09-01", []*float64{new(5.0), new(4.0), new(5.0)}, nil, true},
		{"frost pair", "2027-03-01", []*float64{new(6.0), new(-15.0), new(-15.0)}, []string{domain.FrostBattery}, false},
		{"hard frost", "2026-11-01", []*float64{new(-18.0), new(6.0)}, []string{domain.FrostBattery}, false},
		{"separated frost", "2027-03-01", []*float64{new(-15.0), new(3.0), new(-16.0)}, nil, false},
		{"both", "2026-11-01", []*float64{new(5.0), new(-15.0), new(-15.0)}, []string{domain.ColdTires, domain.FrostBattery}, false},
		{"too far for frost", "2026-11-01", []*float64{new(7.0), new(6.0), new(6.0), new(-18.0)}, nil, false},
		{"outside both seasons", "2027-04-01", []*float64{new(-18.0), new(-16.0), new(-15.0)}, nil, false},
		{"January frost only", "2027-01-01", []*float64{new(-18.0), new(-16.0), new(-15.0)}, []string{domain.FrostBattery}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			now, err := time.Parse(time.DateOnly, tc.date)
			if err != nil {
				t.Fatal(err)
			}
			daily := (fixedWeather{min: tc.min}).Forecast("kazan", now)
			if tc.gap {
				daily.Dates[2] = now.AddDate(0, 0, 3).Format(time.DateOnly)
			}
			var got []string
			for _, trigger := range forecastTriggers("kazan", now, daily) {
				got = append(got, trigger.Kind)
			}
			if !slices.Equal(got, tc.want) {
				t.Fatalf("got %v, want %v", got, tc.want)
			}
		})
	}
}

func TestWeatherOutboxDigestCooldownAndSnooze(t *testing.T) {
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 1234)
	if _, err := db.UpdateNotifications(ctx, scope.UserID, domain.NotificationSettingsPatch{
		CityCode: new("kazan"), WeatherAlerts: new(true),
	}); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 11, 15, 8, 0, 0, 0, time.UTC)
	sender, messages := captureTelegram(t)
	service, err := New(db, sender, "", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	service.SetWeatherForecast(fixedWeather{min: []*float64{new(5.0), new(-15.0), new(-15.0)}})
	hours, err := ParseHours("09-21")
	if err != nil {
		t.Fatal(err)
	}
	check := func(want int) {
		t.Helper()
		if err := db.WakeWeatherReminders(ctx, "kazan"); err != nil {
			t.Fatal(err)
		}
		result, err := service.CheckDue(ctx, hours)
		if err != nil || result.Sent != want {
			t.Fatalf("%s: check = %+v, %v; want %d sends", now, result, err, want)
		}
	}
	check(0)
	now = now.Add(time.Hour)
	check(2)
	if len(messages) != 1 {
		t.Fatalf("messages = %d, want one digest", len(messages))
	}
	msg := <-messages
	if !strings.Contains(msg.text, "зимние шины") || !strings.Contains(msg.text, "АКБ") ||
		len(msg.keyboard.InlineKeyboard) == 0 || msg.keyboard.InlineKeyboard[0][0].Text != "Напомнить через неделю" {
		t.Fatalf("weather digest = %+v", msg)
	}
	snoozed, err := car.SnoozeDeliveredReminders(ctx, 12, "2026-11-15")
	if err != nil || snoozed.RemindOn != "2026-11-22" || snoozed.Already {
		t.Fatalf("first snooze = %+v, %v", snoozed, err)
	}
	again, err := car.SnoozeDeliveredReminders(ctx, 12, "2026-11-16")
	if err != nil || !again.Already || again.RemindOn != snoozed.RemindOn {
		t.Fatalf("repeat snooze = %+v, %v", again, err)
	}
	check(0)
	now = now.AddDate(0, 0, 10)
	service.SetSendHours(hours)
	manualCheck := func(want int) {
		t.Helper()
		result, err := service.CheckAndSend(ctx, scope)
		if err != nil || result.Sent != want {
			t.Fatalf("%s: manual check = %+v, %v; want %d sends", now, result, err, want)
		}
	}
	if _, err := db.UpdateNotifications(ctx, scope.UserID, domain.NotificationSettingsPatch{
		WeatherAlerts: new(false),
	}); err != nil {
		t.Fatal(err)
	}
	manualCheck(0)
	check(0)
	if _, err := db.UpdateNotifications(ctx, scope.UserID, domain.NotificationSettingsPatch{
		WeatherAlerts: new(true),
	}); err != nil {
		t.Fatal(err)
	}
	now = now.Add(-time.Hour)
	if _, _, err := car.CreateReminderOn(ctx, "Обычное напоминание", "2026-11-25", "ordinary-reminder", "2026-11-25"); err != nil {
		t.Fatal(err)
	}
	manualCheck(1) // The ordinary reminder remains available during quiet hours.
	now = now.Add(time.Hour)
	check(2) // Only the two requested follow-ups.
	now = now.AddDate(0, 0, 17)
	check(0)
	now = now.AddDate(0, 0, 1)
	// Even if the sent outbox entries were pruned, the autumn delivery remains
	// deduplicated for the rest of the season.
	if _, err := db.DB.ExecContext(ctx, `DELETE FROM reminder_outbox WHERE state='sent'`); err != nil {
		t.Fatal(err)
	}
	check(1)
	var count int
	if err := db.DB.QueryRowContext(ctx, `SELECT count(*) FROM weather_trigger_deliveries WHERE car_id=?`, scope.CarID).Scan(&count); err != nil || count != 3 {
		t.Fatalf("weather deliveries = %d, %v", count, err)
	}
}

func TestColdWeatherUsesLatestTireChangeover(t *testing.T) {
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 1234)
	if _, err := db.UpdateNotifications(ctx, scope.UserID, domain.NotificationSettingsPatch{
		CityCode: new("kazan"), WeatherAlerts: new(true), MonthlyReport: new(false),
	}); err != nil {
		t.Fatal(err)
	}
	if err := car.SaveTireChangeover(ctx, 0, domain.TireChangeoverInput{
		Season: "winter", Date: "2026-09-14", OdometerKm: 15000,
	}); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 10, 5, 10, 0, 0, 0, time.UTC)
	sender := &fakeSender{}
	service, err := New(db, sender, "", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	service.SetWeatherForecast(fixedWeather{min: []*float64{new(5.0), new(5.0), new(5.0)}})
	if err := db.WakeWeatherReminders(ctx, "kazan"); err != nil {
		t.Fatal(err)
	}
	result, err := service.CheckDue(ctx, Hours{end: 24})
	if err != nil || result.Checked != 1 || result.Sent != 0 || len(sender.sends) != 0 {
		t.Fatalf("check = %+v, %v, messages %+v", result, err, sender.sends)
	}
	for _, changeover := range []domain.TireChangeoverInput{
		{Season: "summer", Date: "2026-09-20", OdometerKm: 15100},
		{Season: "winter", Date: "2026-09-20", OdometerKm: 15050},
	} {
		if err := car.SaveTireChangeover(ctx, 0, changeover); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.WakeWeatherReminders(ctx, "kazan"); err != nil {
		t.Fatal(err)
	}
	result, err = service.CheckDue(ctx, Hours{end: 24})
	if err != nil || result.Sent != 1 || len(sender.sends) != 1 {
		t.Fatalf("after returning to summer tires: check = %+v, %v, messages %+v", result, err, sender.sends)
	}
}

type advanceClockSender struct {
	fakeSender
	advance func()
}

func (s *advanceClockSender) SendReminder(ctx context.Context, chatID int64, text, link string) (int64, error) {
	s.advance()
	return s.fakeSender.SendReminder(ctx, chatID, text, link)
}

func TestWeatherRechecksCityDateAfterScheduledReminder(t *testing.T) {
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 1234)
	if _, err := db.UpdateNotifications(ctx, scope.UserID, domain.NotificationSettingsPatch{
		CityCode: new("vladivostok"), WeatherAlerts: new(true),
	}); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2027, 3, 31, 13, 59, 0, 0, time.UTC)
	if _, _, err := car.CreateReminderOn(ctx, "Обычное напоминание", "2027-03-31", "ordinary-reminder", "2027-03-31"); err != nil {
		t.Fatal(err)
	}
	sender := &advanceClockSender{advance: func() { now = now.Add(time.Minute) }}
	service, err := New(db, sender, "", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	service.SetWeatherForecast(fixedWeather{min: []*float64{new(-18.0), new(-18.0)}})
	result, err := service.CheckDue(ctx, Hours{end: 24})
	if err != nil || result.Sent != 1 || len(sender.sends) != 1 {
		t.Fatalf("crossing local midnight: check = %+v, %v, messages %+v", result, err, sender.sends)
	}
}

func TestUncertainFrostDoesNotRetryNextDay(t *testing.T) {
	ctx := t.Context()
	db := reminderStore(t)
	scope, _ := activeCar(t, db, 1234)
	if _, err := db.UpdateNotifications(ctx, scope.UserID, domain.NotificationSettingsPatch{
		CityCode: new("kazan"), WeatherAlerts: new(true),
	}); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 5, 10, 0, 0, 0, time.UTC)
	key := (domain.WeatherTrigger{Kind: domain.FrostBattery, SeasonKey: "2026-12-05"}).Key()
	if _, err := db.DB.ExecContext(ctx, `INSERT INTO reminder_outbox(car_id,dedup_key,state,attempt)
		VALUES (?,?,'sending','interrupted')`, scope.CarID, key); err != nil {
		t.Fatal(err)
	}
	now = now.AddDate(0, 0, 1)
	sender := &fakeSender{}
	service, err := New(db, sender, "", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	service.SetWeatherForecast(fixedWeather{min: []*float64{new(-18.0)}})
	if err := db.WakeWeatherReminders(ctx, "kazan"); err != nil {
		t.Fatal(err)
	}
	result, err := service.CheckDue(ctx, Hours{end: 24})
	if err != nil || result.Checked != 1 || result.Sent != 0 || len(sender.sends) != 0 {
		t.Fatalf("check = %+v, %v, messages %+v", result, err, sender.sends)
	}
	var state string
	if err := db.DB.QueryRowContext(ctx, `SELECT state FROM reminder_outbox WHERE car_id=? AND dedup_key=?`,
		scope.CarID, key).Scan(&state); err != nil || state != "uncertain" {
		t.Fatalf("state = %q, %v", state, err)
	}
}
