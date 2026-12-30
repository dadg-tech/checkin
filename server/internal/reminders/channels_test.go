package reminders

import (
	"context"
	"encoding/base64"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/notify/ntfy"
	"checkin/server/internal/notify/webpush"
)

type channelTestEmail struct {
	address, title, body string
	calls                int
}

func (s *channelTestEmail) Send(_ context.Context, address, title, body string) error {
	s.address, s.title, s.body = address, title, body
	s.calls++
	return nil
}

type channelTestTransport func(*http.Request) (*http.Response, error)

func (f channelTestTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestWorkerRemindersForLocalAccountOnTwoChannels(t *testing.T) {
	db := reminderStore(t)
	scope, car := activeCar(t, db, domain.LocalAccountID)
	ctx := t.Context()
	now := time.Now()
	mockEmail := &channelTestEmail{}
	service, err := New(db, nil, "https://garage.example", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	channels, err := NewChannels(ctx, db.GarageRepo, ChannelOptions{Email: mockEmail})
	if err != nil {
		t.Fatal(err)
	}
	service.SetChannels(channels)
	ntfyCalls := 0
	ntfyStatus := http.StatusOK
	channels.ntfy = ntfy.New(&http.Client{Transport: channelTestTransport(func(req *http.Request) (*http.Response, error) {
		ntfyCalls++
		if req.URL.String() != "https://notify.example/garage" || req.Header.Get("Tags") != "car" ||
			req.Header.Get("Authorization") != "Bearer abc" {
			t.Errorf("unexpected ntfy delivery")
		}
		return &http.Response{StatusCode: ntfyStatus, Body: http.NoBody}, nil
	})})
	if err := service.RequestNotificationEmail(ctx, scope.UserID, "driver@example.com"); err != nil {
		t.Fatal(err)
	}
	code, _, _ := strings.Cut(strings.TrimPrefix(mockEmail.body, "Ваш код: "), "\n")
	if err := service.ConfirmNotificationEmail(ctx, scope.UserID, code); err != nil {
		t.Fatal(err)
	}
	token, err := service.EncryptNtfyToken("abc")
	if err != nil || token == "abc" {
		t.Fatal("ntfy token was not encrypted")
	}
	if err := db.SaveNtfyConfig(ctx, scope.UserID, "https://notify.example", "garage", &token, new(true)); err != nil {
		t.Fatal(err)
	}
	today := now.Format(time.DateOnly)
	if _, _, err := car.CreateReminderOn(ctx, "Проверить шины", today, "two-channels", today); err != nil {
		t.Fatal(err)
	}
	state, err := service.ChannelState(ctx, scope.UserID)
	if err != nil || state.Telegram.Available || !state.Email.Verified || !state.Ntfy.HasToken {
		t.Fatal("bad state for a personal-key account")
	}
	result, err := service.CheckDue(ctx, Hours{end: 24})
	if err != nil || result.Sent != 1 || ntfyCalls != 1 ||
		mockEmail.address != "driver@example.com" || !strings.Contains(mockEmail.body, "Проверить шины") {
		t.Fatalf("delivery failed: result=%+v ntfy=%d error=%v", result, ntfyCalls, err)
	}
	var sentChannels int
	if err := db.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM notification_channel_outbox WHERE car_id=?
		AND channel IN ('ntfy','email') AND state='sent'`, scope.CarID).Scan(&sentChannels); err != nil || sentChannels != 2 {
		t.Fatalf("sent channels=%d error=%v", sentChannels, err)
	}
	if _, err := service.CheckAndSend(ctx, scope); err != nil || ntfyCalls != 1 {
		t.Fatalf("repeated check redelivered: %d %v", ntfyCalls, err)
	}
	ntfyStatus = http.StatusTooManyRequests
	reminder, _, err := car.CreateReminderOn(ctx, "Проверить масло", today, "rejected-channel", today)
	if err != nil {
		t.Fatal(err)
	}
	result, err = service.CheckAndSend(ctx, scope)
	if err == nil || result.Sent != 1 || ntfyCalls != 2 || !strings.Contains(mockEmail.body, "Проверить масло") {
		t.Fatalf("ntfy rejection blocked email: result=%+v ntfy=%d error=%v", result, ntfyCalls, err)
	}
	var sentAt *string
	loadSentAt := func() {
		t.Helper()
		if err := db.DB.QueryRowContext(ctx, `SELECT sent_at FROM scheduled_reminders WHERE car_id=? AND id=?`,
			scope.CarID, reminder).Scan(&sentAt); err != nil {
			t.Fatal(err)
		}
	}
	loadSentAt()
	if sentAt != nil {
		t.Fatal("partial delivery marked the reminder sent")
	}
	var pending, sent int
	if err := db.DB.QueryRowContext(ctx, `SELECT SUM(CASE WHEN channel='ntfy' AND state='pending' THEN 1 ELSE 0 END),
		SUM(CASE WHEN channel='email' AND state='sent' THEN 1 ELSE 0 END) FROM notification_channel_outbox
		WHERE car_id=? AND dedup_key LIKE ?`, scope.CarID, fmt.Sprintf("scheduled:%d:%%", reminder)).Scan(&pending, &sent); err != nil || pending != 1 || sent != 1 {
		t.Fatalf("partial outbox pending=%d sent=%d, err=%v", pending, sent, err)
	}
	emailCalls := mockEmail.calls
	ntfyStatus = http.StatusOK
	result, err = service.CheckAndSend(ctx, scope)
	loadSentAt()
	if err != nil || result.Sent != 1 || ntfyCalls != 3 || mockEmail.calls != emailCalls || sentAt == nil {
		t.Fatalf("retry result=%+v ntfy=%d email=%d sent_at=%v error=%v", result, ntfyCalls, mockEmail.calls, sentAt, err)
	}

}

func TestExpiredPushSubscriptionIsRemoved(t *testing.T) {
	db := reminderStore(t)
	scope, _ := activeCar(t, db, domain.LocalAccountID)
	ctx := t.Context()
	channels, err := NewChannels(ctx, db.GarageRepo, ChannelOptions{})
	if err != nil {
		t.Fatal(err)
	}
	public, private, err := webpush.GenerateKeys()
	if err != nil {
		t.Fatal(err)
	}
	auth, err := channels.pushCipher.Seal(base64.RawURLEncoding.EncodeToString(make([]byte, 16)))
	if err != nil {
		t.Fatal(err)
	}
	sub := domain.WebPushSubscription{UserID: scope.UserID, Endpoint: "https://push.example/expired",
		P256DH: public, Auth: auth, CreatedAt: domain.Timestamp()}
	if err := db.SaveWebPushSubscription(ctx, sub); err != nil {
		t.Fatal(err)
	}
	channels.push, err = webpush.New(public, private, "mailto:notifications@example.com",
		&http.Client{Transport: channelTestTransport(func(*http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: http.StatusGone, Body: http.NoBody}, nil
		})})
	if err != nil {
		t.Fatal(err)
	}
	if err := channels.send(ctx, scope.UserID, domain.ChannelWebPush, ChannelMessage{Body: "test"}, true, time.Now()); err == nil {
		t.Fatal("expired push reported success")
	}
	subs, err := db.WebPushSubscriptions(ctx, scope.UserID)
	if err != nil || len(subs) != 0 {
		t.Fatalf("expired subscription was retained: %d %v", len(subs), err)
	}
}

type channelTestTelegram func(context.Context, int64, string, string) (int64, error)

func (f channelTestTelegram) SendReminder(ctx context.Context, chatID int64, text, link string) (int64, error) {
	return f(ctx, chatID, text, link)
}

func TestAssignedReminderRevalidatesEligibilityBeforeEachChannel(t *testing.T) {
	for _, change := range []string{"revoke member", "clear assignment"} {
		t.Run(change, func(t *testing.T) {
			db := reminderStore(t)
			ctx := t.Context()
			scope, car := activeCar(t, db, 71440)
			const memberChat int64 = 71441
			member, _ := activeCar(t, db, memberChat)
			if _, err := db.DB.ExecContext(ctx, `INSERT INTO car_members (owner_user_id, car_id, member_user_id, role, created_at)
				VALUES (?, ?, ?, 'viewer', ?)`, scope.UserID, scope.CarID, member.UserID, domain.Timestamp()); err != nil {
				t.Fatal(err)
			}
			if err := db.SaveNtfyConfig(ctx, member.UserID, "https://notify.example", "garage", nil, new(true)); err != nil {
				t.Fatal(err)
			}
			now := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
			today := now.Format(time.DateOnly)
			item := domain.NewMaintenance(domain.MaintenanceDocument)
			item.Title, item.DueDate, item.AssignedUserID = "Household task", new("2026-12-13"), &member.UserID
			saved, err := car.CreateMaintenance(ctx, item, today)
			if err != nil {
				t.Fatal(err)
			}
			var telegramCalls, ntfyCalls int
			sender := channelTestTelegram(func(ctx context.Context, chatID int64, _, _ string) (int64, error) {
				telegramCalls++
				if chatID != memberChat {
					t.Errorf("wrong recipient %d", chatID)
				}
				if change == "revoke member" {
					return 1, db.RemoveFamilyMember(ctx, scope.UserID, member.UserID, scope.CarID)
				}
				_, err := car.AssignMaintenance(ctx, saved.ID, nil, today)
				return 1, err
			})
			service, err := New(db, sender, "https://garage.example", func() time.Time { return now })
			if err != nil {
				t.Fatal(err)
			}
			channels, err := NewChannels(ctx, db.GarageRepo, ChannelOptions{})
			if err != nil {
				t.Fatal(err)
			}
			channels.ntfy = ntfy.New(&http.Client{Transport: channelTestTransport(func(*http.Request) (*http.Response, error) {
				ntfyCalls++
				return &http.Response{StatusCode: http.StatusOK, Body: http.NoBody}, nil
			})})
			service.SetChannels(channels)
			service.SetSendHours(Hours{end: 24})
			if _, err := service.CheckAndSend(ctx, scope); err != nil || telegramCalls != 1 || ntfyCalls != 0 {
				t.Fatalf("telegram calls=%d ntfy calls=%d, err=%v", telegramCalls, ntfyCalls, err)
			}
			var marks int
			if err := db.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM reminder_deliveries WHERE car_id=?`, scope.CarID).Scan(&marks); err != nil || marks != 0 {
				t.Fatalf("completion marks=%d, err=%v", marks, err)
			}
		})
	}
}

func TestGeneratedVAPIDKeyPersistsEncryptedWithDeploymentSecret(t *testing.T) {
	db := reminderStore(t)
	ctx := t.Context()
	secret := make([]byte, 32)
	channels, err := NewChannels(ctx, db.GarageRepo, ChannelOptions{Secret: secret})
	if err != nil {
		t.Fatal(err)
	}
	var stored string
	if err := db.DB.QueryRowContext(ctx, `SELECT private_key FROM push_vapid_keys WHERE id=1`).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	private, err := channels.pushCipher.Open(stored)
	if err != nil || private == "" || stored == private {
		t.Fatalf("generated VAPID key was not sealed, err=%v", err)
	}
	if _, err := channels.ntfyCipher.Open(stored); err == nil {
		t.Fatal("ntfy and Web Push used the same encryption key")
	}
	restarted, err := NewChannels(ctx, db.GarageRepo, ChannelOptions{Secret: secret})
	if err != nil || restarted.push.PublicKey() != channels.push.PublicKey() {
		t.Fatalf("loading encrypted VAPID key after restart: %v", err)
	}
}
