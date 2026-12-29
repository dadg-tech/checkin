package reminders

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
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
