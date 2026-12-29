package reminders

import (
	"context"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"github.com/go-telegram/bot"
)

type householdReminderSender struct {
	chats      []int64
	rejectChat int64
}

func (s *householdReminderSender) SendReminder(_ context.Context, chatID int64, _, _ string) (int64, error) {
	s.chats = append(s.chats, chatID)
	if chatID == s.rejectChat {
		return 0, bot.ErrorForbidden
	}
	return int64(len(s.chats)), nil
}

func TestAssignedMaintenanceReminderRouting(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name                                                                   string
		ownerNoChat, optedOut, revoked, noChat, rejected, quiet, ownerOptedOut bool
	}{
		{name: "due soon and overdue with owner opted out", ownerOptedOut: true},
		{name: "quiet hours defer delivery", quiet: true},
		{name: "revoked member falls back to owner", revoked: true},
		{name: "member opted out falls back to owner", optedOut: true},
		{name: "member without Telegram falls back to owner", noChat: true},
		{name: "Telegram refusal falls back to owner", rejected: true},
		{name: "scheduled delivery when only assignee has Telegram", ownerNoChat: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			db := reminderStore(t)
			const ownerChat, memberChat = int64(71440), int64(71441)
			scope, car := activeCar(t, db, ownerChat)
			var memberID domain.UserID
			if err := db.DB.QueryRowContext(ctx, `INSERT INTO users (telegram_id, display_name, created_at, updated_at)
                VALUES (?, 'Household viewer', ?, ?) RETURNING id`, memberChat, domain.Timestamp(), domain.Timestamp()).Scan(&memberID); err != nil {
				t.Fatal(err)
			}
			if _, err := db.DB.ExecContext(ctx, `INSERT INTO car_members (owner_user_id, car_id, member_user_id, role, created_at)
				VALUES (?, ?, ?, 'viewer', ?)`, scope.UserID, scope.CarID, memberID, domain.Timestamp()); err != nil {
				t.Fatal(err)
			}
			item := domain.NewMaintenance(domain.MaintenanceDocument)
			item.Title, item.DueDate, item.AssignedUserID = "Household task", new("2026-12-13"), &memberID
			if _, err := car.CreateMaintenance(ctx, item, "2026-12-11"); err != nil {
				t.Fatal(err)
			}
			disable := func(id domain.UserID) {
				t.Helper()
				if _, err := db.UpdateNotifications(ctx, id, domain.NotificationSettingsPatch{DueSoon: new(false), Overdue: new(false)}); err != nil {
					t.Fatal(err)
				}
			}
			if tc.ownerOptedOut {
				disable(scope.UserID)
			}
			if tc.optedOut {
				disable(memberID)
			}
			if tc.ownerNoChat {
				if err := db.LinkDADGIdentityWithLink(ctx, scope.UserID, "https://id.example", "owner", "household-owner", 1); err != nil {
					t.Fatal(err)
				}
			}
			if tc.revoked {
				if err := db.RemoveFamilyMember(ctx, scope.UserID, memberID, scope.CarID); err != nil {
					t.Fatal(err)
				}
			}
			for id, clear := range map[domain.UserID]bool{scope.UserID: tc.ownerNoChat, memberID: tc.noChat} {
				if clear {
					if _, err := db.DB.ExecContext(ctx, "UPDATE users SET telegram_id = NULL WHERE id = ?", id); err != nil {
						t.Fatal(err)
					}
				}
			}

			now := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
			sender := &householdReminderSender{}
			if tc.rejected {
				sender.rejectChat = memberChat
			}
			service, err := New(db, sender, "", func() time.Time { return now })
			if err != nil {
				t.Fatal(err)
			}
			hours, err := ParseHours("09-21")
			if err != nil {
				t.Fatal(err)
			}
			service.SetSendHours(hours)
			if tc.quiet {
				now = now.Add(-2 * time.Hour)
				result, err := service.CheckAndSend(ctx, scope)
				if err != nil || result.Sent != 0 || len(sender.chats) != 0 {
					t.Fatalf("quiet hours = %+v, %v, chats %v", result, err, sender.chats)
				}
				now = now.Add(2 * time.Hour)
			}
			check := func(want int) {
				t.Helper()
				var result domain.ReminderCheckResult
				var err error
				if tc.ownerNoChat {
					result, err = service.CheckDue(ctx, hours)
				} else {
					result, err = service.CheckAndSend(ctx, scope)
				}
				if err != nil || result.Sent != want {
					t.Fatalf("reminder = %+v, %v, chats %v, want %d deliveries", result, err, sender.chats, want)
				}
			}
			check(1)
			check(0)
			wantChat, wantAttempts := memberChat, 1
			if tc.optedOut || tc.revoked || tc.noChat || tc.rejected {
				wantChat = ownerChat
			}
			if tc.rejected {
				wantAttempts = 2
			}
			if len(sender.chats) != wantAttempts || sender.chats[wantAttempts-1] != wantChat {
				t.Fatalf("chats = %v, want %d attempts ending with %d", sender.chats, wantAttempts, wantChat)
			}
			now = now.AddDate(0, 0, 3)
			check(1)
			check(0)
			if len(sender.chats) != wantAttempts*2 || sender.chats[len(sender.chats)-1] != wantChat {
				t.Fatalf("overdue chats = %v, want %d attempts ending with %d", sender.chats, wantAttempts*2, wantChat)
			}
		})
	}
}
