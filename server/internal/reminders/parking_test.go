package reminders

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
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
