package reminders

import (
	"context"
	"errors"
	"math/big"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func TestWeeklyDigestTime(t *testing.T) {
	const sunday = "2026-12-20T07:00:00Z"
	for _, tc := range []struct{ now, want string }{
		{"2026-12-19T22:00:00Z", sunday},
		{"2026-12-20T06:59:59Z", sunday},
		{sunday, sunday},
		{"2026-12-20T13:00:00Z", sunday},
		{"2026-12-20T21:00:00Z", "2026-12-27T07:00:00Z"},
	} {
		now, err := time.Parse(time.RFC3339, tc.now)
		if err != nil {
			t.Fatal(err)
		}
		if got := store.WeeklyDigestTime(now).UTC().Format(time.RFC3339); got != tc.want {
			t.Errorf("digest time at %s = %s, want %s", tc.now, got, tc.want)
		}
	}
}

func TestWeeklyDigestText(t *testing.T) {
	d := &store.WeeklyDigest{
		CarName: "BMW <M5>", DistanceKm: new(int64(340)),
		WeekSpendKopecks: big.NewInt(420000), WeeklyNormKopecks: big.NewInt(350000),
		UpcomingMaintenance: []store.WeeklyDigestEvent{{Title: "ТО & масло", Status: domain.MaintenanceOverdue}},
		UpcomingInsurance:   []store.WeeklyDigestEvent{{Title: "ОСАГО", Date: "2026-12-27"}},
	}
	trigger := domain.WeatherTrigger{Kind: domain.FrostBattery}
	got := weeklyDigestText(d, []domain.WeatherTrigger{trigger}, "RUB")
	for _, want := range []string{"🚘", "Пульс гаража", "BMW &lt;M5&gt;", "<blockquote>",
		"Пробег за неделю · 340 км", "Траты · 4 200 ₽ · норма ~3 500 ₽/нед (+20%)",
		"<b>На следующей неделе</b>", "ТО &amp; масло · просрочено", "ОСАГО · истекает 27.12", trigger.Title()} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in %s", want, got)
		}
	}
	empty := weeklyDigestText(&store.WeeklyDigest{WeekSpendKopecks: new(big.Int)}, nil, "RUB")
	if !strings.Contains(empty, "нужны два замера") || !strings.Contains(empty, "Спокойная неделя") || strings.Contains(empty, "норма") {
		t.Fatalf("empty digest: %s", empty)
	}
}

func TestWeeklyDigestDelivery(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 101)
	if _, err := db.UpdateNotifications(ctx, scope.UserID, domain.NotificationSettingsPatch{
		MonthlyReport: new(false), CityCode: new("moscow"), WeatherAlerts: new(true),
	}); err != nil {
		t.Fatal(err)
	}
	addExpense(t, car, "2026-12-19", 420000)
	now := time.Date(2026, 12, 20, 6, 59, 0, 0, time.UTC)
	sender := &fakeSender{failChat: 101}
	svc, err := New(db, sender, "", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	svc.SetWeatherForecast(fixedWeather{min: []*float64{new(-18.0)}})
	countDigests := func() int {
		t.Helper()
		var count int
		for _, msg := range sender.sends {
			if strings.Contains(msg.text, "Пульс гаража") {
				count++
				if !strings.Contains(msg.text, (domain.WeatherTrigger{Kind: domain.FrostBattery}).Title()) {
					t.Errorf("digest omitted the weather trigger: %s", msg.text)
				}
			}
		}
		return count
	}
	if err := svc.sendWeeklyDigest(ctx, scope); err != nil || countDigests() != 0 {
		t.Fatalf("early weekly digest: %v", err)
	}
	now = now.Add(time.Minute)
	if err := svc.sendWeeklyDigest(ctx, scope); !errors.Is(err, errSend) || countDigests() != 1 {
		t.Fatalf("failed Telegram send: %v", err)
	}
	sender.failChat = 0
	for range 2 {
		if _, err := svc.CheckAll(ctx); err != nil {
			t.Fatal(err)
		}
	}
	if got := countDigests(); got != 2 {
		t.Fatalf("digest attempts = %d, want one failed attempt and one successful retry", got)
	}
}

type digestTestSender func() (int64, error)

func (send digestTestSender) SendReminder(context.Context, int64, string, string) (int64, error) {
	return send()
}

func TestWeeklyDigestDoesNotRetryUncertainDelivery(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name string
		id   int64
		err  error
	}{
		{name: "timeout", err: context.DeadlineExceeded},
		{name: "missing message ID", err: errMissingMessageID},
		{name: "failed acknowledgment write", id: 42},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			db := reminderStore(t)
			scope, car := activeCar(t, db, 101)
			addExpense(t, car, "2026-12-19", 420000)
			if tc.id > 0 {
				if _, err := db.DB.ExecContext(ctx, `CREATE TRIGGER fail_digest_ack
					BEFORE UPDATE OF telegram_message_id ON weekly_digest_deliveries
					BEGIN SELECT RAISE(ABORT, 'failed acknowledgment'); END`); err != nil {
					t.Fatal(err)
				}
			}
			now := time.Date(2026, 12, 20, 7, 0, 0, 0, time.UTC)
			attempts := 0
			svc, err := New(db, digestTestSender(func() (int64, error) {
				attempts++
				if tc.err == errMissingMessageID {
					return 0, nil
				}
				return tc.id, tc.err
			}), "", func() time.Time { return now })
			if err != nil {
				t.Fatal(err)
			}
			err = svc.sendWeeklyDigest(ctx, scope)
			if (tc.err != nil && !errors.Is(err, tc.err)) ||
				(tc.err == nil && (err == nil || !strings.Contains(err.Error(), "failed acknowledgment"))) {
				t.Fatalf("first delivery error = %v", err)
			}
			now = now.Add(time.Hour)
			if err := svc.sendWeeklyDigest(ctx, scope); err != nil || attempts != 1 {
				t.Fatalf("after retry: %d send attempts, error %v", attempts, err)
			}
		})
	}
}
