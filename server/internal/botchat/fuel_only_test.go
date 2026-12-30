package botchat

import (
	"fmt"
	"strings"
	"testing"

	"checkin/server/internal/access"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func TestFuelOnlyMemberRecordsOnlyOwnFuel(t *testing.T) {
	t.Parallel()
	for _, gated := range []bool{false, true} {
		t.Run(fmt.Sprintf("gated=%t", gated), func(t *testing.T) {
			t.Parallel()
			ctx := t.Context()
			svc, db, messenger, _ := setupBotTest(t)
			member, err := db.account.EnsureUserWithDefaultCar(ctx, 888, "Гость")
			if err != nil {
				t.Fatal(err)
			}
			for _, id := range []int64{777, 888} {
				if err := db.account.GrantWhitelist(ctx, id); err != nil {
					t.Fatal(err)
				}
			}
			if gated {
				svc.SetAccess(access.NewGate(db.account, access.Config{}))
			}
			if _, err := db.account.DB.ExecContext(ctx, `INSERT INTO car_members(owner_user_id, car_id, member_user_id, role, created_at)
				VALUES (?, ?, ?, 'fuel_only', ?)`, db.scope.UserID, db.scope.CarID, member.ID, domain.Timestamp()); err != nil {
				t.Fatal(err)
			}
			owner := store.WithActor(ctx, db.scope.UserID)
			day := svc.clock().Format("2006-01-02")
			item, err := db.CreateMaintenance(owner, domain.MaintenanceItem{
				Kind: domain.MaintenanceService, Title: "Масло", DueDate: new(day), IntervalMonths: new(int64(12)),
			}, day)
			if err != nil {
				t.Fatal(err)
			}
			ownerFuel, _, err := db.CreateExpenseWithTemplate(owner, domain.Expense{Category: domain.Fuel, Amount: 100000, Date: day, Source: domain.Manual}, "", nil)
			if err != nil {
				t.Fatal(err)
			}

			svc.HandleUpdate(ctx, callbackUpdate(888, 888, fmt.Sprintf("car:pick:%d", db.scope.CarID)))
			state, err := db.account.TelegramState(ctx, 888)
			if err != nil || state.ActiveCarID != db.scope.CarID || state.UserID != db.scope.UserID {
				t.Fatalf("selected car state = %+v, %v", state, err)
			}

			message := 100
			say := func(text string) string {
				t.Helper()
				message++
				update := textUpdate(888, 888, text)
				update.Message.ID = message
				svc.HandleUpdate(ctx, update)
				return messenger.lastMessage().Text
			}
			snapshot := func() string {
				t.Helper()
				var out strings.Builder
				for _, table := range []string{
					"expenses", "odometer_readings", "service_logs", "symptoms", "parking_sessions",
					"scheduled_reminders", "reminder_snoozes", "part_candidates", "attachments",
				} {
					var count int
					if err := db.account.DB.QueryRowContext(ctx, "SELECT COUNT(*) FROM "+table+" WHERE car_id = ?", db.scope.CarID).Scan(&count); err != nil {
						t.Fatal(err)
					}
					fmt.Fprintf(&out, "%s=%d ", table, count)
				}
				var done *string
				if err := db.account.DB.QueryRowContext(ctx, "SELECT last_done_date FROM maintenance_items WHERE id = ?", item.ID).Scan(&done); err != nil {
					t.Fatal(err)
				}
				fmt.Fprintf(&out, "maintenance_done=%t", done != nil)
				return out.String()
			}

			before := snapshot()
			for _, text := range []string{
				"мойка 500", "пробег 99999", "напомни завтра проверить шины", "припарковался у дома",
				"/symptom стук спереди", "сервис 5000",
			} {
				if reply := say(text); !strings.Contains(reply, "только заправки") {
					t.Errorf("%q reply = %q", text, reply)
				}
				if after := snapshot(); after != before {
					t.Fatalf("%q changed records:\n%s\n%s", text, before, after)
				}
				say("/cancel")
			}
			key := callbackCarKey(db.scope.CarID)
			for _, data := range []string{
				domain.TaskCallback("ok"+day, item), domain.TaskCallback("week", item), fmt.Sprintf("undo:exp:%d", ownerFuel.ID),
			} {
				svc.HandleUpdate(ctx, callbackUpdate(888, 888, key+":"+data))
				if after := snapshot(); after != before {
					t.Fatalf("%q changed records:\n%s\n%s", data, before, after)
				}
			}

			say("бензин 1500")
			var id int64
			var author domain.UserID
			var category string
			if err := db.account.DB.QueryRowContext(ctx, `SELECT id, created_by_user_id, category FROM expenses
				WHERE car_id = ? AND amount_kopecks = 150000`, db.scope.CarID).Scan(&id, &author, &category); err != nil {
				t.Fatalf("fuel was not saved: %v; reply %q", err, messenger.lastMessage().Text)
			}
			if author != member.ID || category != string(domain.Fuel) {
				t.Fatalf("fuel author %d, category %s", author, category)
			}
			svc.HandleUpdate(ctx, callbackUpdate(888, 888, fmt.Sprintf("%s:undo:exp:%d", key, id)))
			if after := snapshot(); after != before {
				t.Fatalf("own fuel was not undone:\n%s\n%s", before, after)
			}
		})
	}
}

// A role without its own rules must never be treated as the car owner.
func TestMemberScopeKeepsCarOwner(t *testing.T) {
	t.Parallel()
	for _, role := range []domain.AccessRole{domain.RoleEditor, domain.RoleFuelOnly, domain.RoleViewer} {
		if got := stateOwner(2, domain.CarOption{ID: 5, AccessRole: role, OwnerUserID: 1}); got != 1 {
			t.Errorf("%s state owner = %d, want 1", role, got)
		}
		s := &chatSession{Service: &Service{forCar: func(domain.CarScope) botchatCar { return nil }}, user: domain.User{ID: 2}}
		if _, ok := s.fuelReminderCar(domain.CarOption{ID: 5, AccessRole: role, OwnerUserID: 1, WritesAllowed: true}); ok {
			t.Errorf("%s can use the owner's fuel reminder", role)
		}
	}
}
