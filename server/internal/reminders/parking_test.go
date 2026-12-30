package reminders

import (
	"context"
	"encoding/base64"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/notify/webpush"
	"checkin/server/internal/store"
)

type parkingTestSender struct {
	fakeSender
	message deliveryMessage
}

func (s *parkingTestSender) sendDelivery(ctx context.Context, chatID int64, msg deliveryMessage) (int64, error) {
	s.message = msg
	return s.SendReminder(ctx, chatID, msg.Text, msg.LinkURL)
}

func TestParkingWarningDuringQuietHoursRetriesRefusal(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	const telegramID = 1234
	_, car := activeCar(t, db, telegramID)
	if err := db.GrantWhitelist(ctx, telegramID); err != nil {
		t.Fatal(err)
	}
	start := time.Date(2026, 12, 11, 1, 0, 0, 0, time.UTC)
	in := domain.StartParkingInput{SpotNote: "P2 <north>", ZoneCode: "1001", CityCode: "msk",
		DurationMinutes: new(30), HourlyRateKopecks: new(int64(20000))}
	if _, _, err := car.StartParking(ctx, in, nil, start); err != nil {
		t.Fatal(err)
	}
	sender := &parkingTestSender{fakeSender: fakeSender{failChat: telegramID}}
	service, err := New(db, sender, "https://garage.example", func() time.Time { return start.Add(20 * time.Minute) })
	if err != nil {
		t.Fatal(err)
	}
	service.SetSendHours(Hours{start: 9, end: 18})
	if sent, err := service.CheckDueParkingTimers(ctx); sent != 0 || !errors.Is(err, errSend) {
		t.Fatalf("first delivery: %d, %v", sent, err)
	}
	sender.failChat = 0
	if sent, err := service.CheckDueParkingTimers(ctx); sent != 1 || err != nil {
		t.Fatalf("retry: %d, %v", sent, err)
	}
	msg := sender.message
	if !msg.HTML || !strings.Contains(msg.Text, "~10 мин") || !strings.Contains(msg.Text, "P2 &lt;north&gt;") ||
		!strings.Contains(msg.Text, "100 ₽") || !strings.Contains(msg.LinkURL, "action=parking") ||
		len(msg.Buttons) != 3 || msg.Buttons[2][0].CopyText == nil || msg.Buttons[2][0].CopyText.Text != "Х1" {
		t.Fatalf("warning: %+v", msg)
	}
	if sent, err := service.CheckDueParkingTimers(ctx); sent != 0 || err != nil {
		t.Fatalf("duplicate warning: %d, %v", sent, err)
	}
}

func TestParkingWarningUsesMemberAuthorsTelegramPreference(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	const ownerChat, memberChat = 1234, 1235
	owner, _ := activeCar(t, db, ownerChat)
	member, _ := activeCar(t, db, memberChat)
	if err := db.GrantWhitelist(ctx, ownerChat); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `INSERT INTO car_members (owner_user_id, car_id, member_user_id, role, created_at)
		VALUES (?, ?, ?, 'editor', ?)`, owner.UserID, owner.CarID, member.UserID, domain.Timestamp()); err != nil {
		t.Fatal(err)
	}
	memberCar, err := db.AuthorizeCar(ctx, member.UserID, owner.CarID, store.PermRecord)
	if err != nil {
		t.Fatal(err)
	}
	start := time.Date(2026, 12, 11, 1, 0, 0, 0, time.UTC)
	now := start.Add(20 * time.Minute)
	in := domain.StartParkingInput{SpotNote: "P2", DurationMinutes: new(30)}
	if _, _, err := db.ForCar(memberCar).StartParking(ctx, in, nil, start); err != nil {
		t.Fatal(err)
	}
	setTelegram := func(enabled bool) {
		t.Helper()
		if err := db.PatchNotificationChannels(ctx, member.UserID, domain.NotificationChannelsPatch{Telegram: &enabled}); err != nil {
			t.Fatal(err)
		}
	}
	setTelegram(false)
	if warnings, err := db.ClaimDueParkingWarnings(ctx, now, 1); err != nil || len(warnings) != 0 {
		t.Fatalf("disabled member claimed: %d, %v", len(warnings), err)
	}
	sender := &parkingTestSender{}
	service, err := New(db, sender, "https://garage.example", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	setTelegram(true)
	warnings, err := db.ClaimDueParkingWarnings(ctx, now, 1)
	if err != nil || len(warnings) != 1 {
		t.Fatalf("enabled member not claimed: %d, %v", len(warnings), err)
	}
	setTelegram(false)
	if sent, err := service.sendParkingWarning(ctx, warnings[0], now); err != nil || sent || len(sender.sends) != 0 {
		t.Fatalf("sent to member who disabled Telegram after the claim: %v, %v", sent, err)
	}
	setTelegram(true)
	if sent, err := service.CheckDueParkingTimers(ctx); err != nil || sent != 1 || sender.sends[0].chatID != memberChat {
		t.Fatalf("warning not sent to the author: %d, %+v, %v", sent, sender.sends, err)
	}
}

func attachParkingPush(t *testing.T, db *store.Store, service *Service, userID domain.UserID, transport channelTestTransport) {
	t.Helper()
	ctx := t.Context()
	channels, err := NewChannels(ctx, db.GarageRepo, ChannelOptions{})
	if err != nil {
		t.Fatal(err)
	}
	public, private, err := webpush.GenerateKeys()
	if err != nil {
		t.Fatal(err)
	}
	channels.push, err = webpush.New(public, private, "mailto:notifications@example.com", &http.Client{Transport: transport})
	if err != nil {
		t.Fatal(err)
	}
	service.SetChannels(channels)
	auth, err := service.EncryptWebPushAuth(base64.RawURLEncoding.EncodeToString(make([]byte, 16)))
	if err != nil {
		t.Fatal(err)
	}
	if err := db.SaveWebPushSubscription(ctx, domain.WebPushSubscription{
		UserID: userID, Endpoint: "https://push.example/parking", P256DH: public, Auth: auth, CreatedAt: domain.Timestamp(),
	}); err != nil {
		t.Fatal(err)
	}
}

func TestParkingWarningPushWithoutTelegram(t *testing.T) {
	ctx := t.Context()
	db := reminderStore(t)
	owner, _ := activeCar(t, db, 1234)
	if err := db.GrantWhitelist(ctx, 1234); err != nil {
		t.Fatal(err)
	}
	member, err := db.EnsureDADGUserWithDefaultCar(ctx, "issuer", "driver", "Driver")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `INSERT INTO car_members (owner_user_id, car_id, member_user_id, role, created_at)
		VALUES (?, ?, ?, 'editor', ?)`, owner.UserID, owner.CarID, member.ID, domain.Timestamp()); err != nil {
		t.Fatal(err)
	}
	scope, err := db.AuthorizeCar(ctx, member.ID, owner.CarID, store.PermRecord)
	if err != nil {
		t.Fatal(err)
	}
	car := db.ForCar(scope)
	start := time.Date(2026, 12, 11, 1, 0, 0, 0, time.UTC)
	now := start.Add(20 * time.Minute)
	service, err := New(db, nil, "", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	calls := 0
	attachParkingPush(t, db, service, member.ID, func(req *http.Request) (*http.Response, error) {
		calls++
		if req.Header.Get("TTL") != "600" || req.Header.Get("Urgency") == "low" || req.ContentLength == 0 {
			t.Error("expected an audible push that expires with the parking timer")
		}
		return &http.Response{StatusCode: http.StatusCreated, Body: http.NoBody}, nil
	})
	p, _, err := car.StartParking(ctx, domain.StartParkingInput{DurationMinutes: new(30), SpotNote: "private spot"}, nil, start)
	if err != nil {
		t.Fatal(err)
	}
	warnings, err := db.ClaimDueParkingWarnings(ctx, now, 1)
	if err != nil || len(warnings) != 1 {
		t.Fatalf("missing push-only warning: %v, %v", warnings, err)
	}
	msg, err := service.parkingPush(warnings[0], now)
	if err != nil || !strings.Contains(msg.Body, "04:30 МСК") || strings.Contains(msg.Body, "private spot") ||
		!strings.Contains(msg.LinkURL, "action=parking") || !strings.Contains(msg.LinkURL, "car=") || msg.Tag == "" {
		t.Fatalf("parking notification: %+v, %v", msg, err)
	}
	setPush := func(enabled bool) {
		t.Helper()
		if err := db.PatchNotificationChannels(ctx, member.ID, domain.NotificationChannelsPatch{WebPush: &enabled}); err != nil {
			t.Fatal(err)
		}
	}
	setPush(false)
	if sent, err := service.sendParkingWarning(ctx, warnings[0], now); err != nil || sent || calls != 0 {
		t.Fatalf("disabled after claim: %v, %v, calls=%d", sent, err, calls)
	}
	setPush(true)
	check := func(want, total int) {
		t.Helper()
		if sent, err := service.CheckDueParkingTimers(ctx); err != nil || sent != want || calls != total {
			t.Fatalf("sent=%d err=%v pushes=%d", sent, err, calls)
		}
	}
	check(1, 1)
	check(0, 1)
	active, err := car.ActiveParking(ctx)
	if err != nil || active == nil || active.WarnSentAt == nil {
		t.Fatalf("warning not confirmed: %+v, %v", active, err)
	}
	if _, err := car.UpdateParking(ctx, p.ID, domain.UpdateParkingInput{ExtendMinutes: new(30)}, now); err != nil {
		t.Fatal(err)
	}
	check(0, 1)
	now = start.Add(50 * time.Minute)
	check(1, 2)
}

func TestParkingWarningRetriesOnlyFailedChannel(t *testing.T) {
	for _, failed := range []domain.NotificationChannel{domain.ChannelWebPush, domain.ChannelTelegram} {
		t.Run(string(failed), func(t *testing.T) {
			ctx := t.Context()
			db := reminderStore(t)
			const chatID = 1234
			scope, car := activeCar(t, db, chatID)
			if err := db.GrantWhitelist(ctx, chatID); err != nil {
				t.Fatal(err)
			}
			start := time.Date(2026, 12, 11, 1, 0, 0, 0, time.UTC)
			sender := &fakeSender{}
			service, err := New(db, sender, "https://garage.example", func() time.Time { return start.Add(20 * time.Minute) })
			if err != nil {
				t.Fatal(err)
			}
			if failed == domain.ChannelTelegram {
				sender.failChat = chatID
			}
			pushes := 0
			attachParkingPush(t, db, service, scope.UserID, func(*http.Request) (*http.Response, error) {
				pushes++
				status := http.StatusCreated
				if pushes == 1 && failed == domain.ChannelWebPush {
					status = http.StatusTooManyRequests
				}
				return &http.Response{StatusCode: status, Body: http.NoBody}, nil
			})
			if _, _, err := car.StartParking(ctx, domain.StartParkingInput{DurationMinutes: new(30)}, nil, start); err != nil {
				t.Fatal(err)
			}
			if sent, err := service.CheckDueParkingTimers(ctx); err == nil || sent != 0 || pushes != 1 || len(sender.sends) != 1 {
				t.Fatalf("partial delivery: sent=%d err=%v pushes=%d telegram=%d", sent, err, pushes, len(sender.sends))
			}
			sender.failChat = 0
			wantPush, wantTelegram := 2, 1
			if failed == domain.ChannelTelegram {
				wantPush, wantTelegram = 1, 2
			}
			for _, want := range []int{1, 0} {
				if sent, err := service.CheckDueParkingTimers(ctx); err != nil || sent != want || pushes != wantPush || len(sender.sends) != wantTelegram {
					t.Fatalf("retry: sent=%d err=%v pushes=%d telegram=%d", sent, err, pushes, len(sender.sends))
				}
			}
		})
	}
}

func TestParkingWarningRechecksTimerBeforePush(t *testing.T) {
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 1234)
	if err := db.GrantWhitelist(ctx, 1234); err != nil {
		t.Fatal(err)
	}
	start := time.Date(2026, 12, 11, 1, 0, 0, 0, time.UTC)
	now := start.Add(20 * time.Minute)
	session, _, err := car.StartParking(ctx, domain.StartParkingInput{DurationMinutes: new(30)}, nil, start)
	if err != nil {
		t.Fatal(err)
	}
	sender := channelTestTelegram(func(ctx context.Context, _ int64, _, _ string) (int64, error) {
		_, err := car.UpdateParking(ctx, session.ID, domain.UpdateParkingInput{ExtendMinutes: new(30)}, now)
		return 1, err
	})
	service, err := New(db, sender, "", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	attachParkingPush(t, db, service, scope.UserID, func(*http.Request) (*http.Response, error) {
		t.Error("sent a push for a timer extended during Telegram delivery")
		return &http.Response{StatusCode: http.StatusCreated, Body: http.NoBody}, nil
	})
	if _, err := service.CheckDueParkingTimers(ctx); err != nil {
		t.Fatal(err)
	}
	active, err := car.ActiveParking(ctx)
	if err != nil || active == nil || active.WarnSentAt != nil || *active.ExpiresAt == *session.ExpiresAt {
		t.Fatalf("old claim affected the extended timer: %+v, %v", active, err)
	}
}
