package botchat

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/ai"
	"checkin/server/internal/domain"
	"checkin/server/internal/intake"
	"checkin/server/internal/store"
	"github.com/go-telegram/bot/models"
)

func panelUpdate(msg *fakeMessenger, id int, caption string) *models.Update {
	msg.files["panel"] = albumJPEG(0)
	update := textUpdate(777, 777, "")
	update.Message.ID = id
	update.Message.Photo = []models.PhotoSize{{FileID: "panel"}}
	update.Message.Caption = caption
	return update
}

func TestDashboardPhotoCompletesQuickFuelAndRecalculatesMileage(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, dir := setupBotTest(t)
	svc.SetIntake(intake.NewEngine(transcript("TRIP A 198.2 km\nODO 84 700 km"), nil, nil))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "бензин 3200, 40 л, 84200 км вчера"))
	due := int64(84600)
	item := domain.NewMaintenance(domain.MaintenanceService)
	item.Title, item.DueOdometerKm = "Масло", &due
	if _, err := db.CreateMaintenance(ctx, item, "2026-12-11"); err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "бензин 3200, 40 л"))
	if !strings.Contains(msg.lastMessage().Text, "фото приборки") {
		t.Fatalf("missing follow-up hint: %s", msg.lastMessage().Text)
	}
	svc.SetIntake(intake.NewEngine(transcript("TRIP A 198.2 km\nODO 84 700 km"), nil, nil))
	update := panelUpdate(msg, 171, "")
	if _, err := db.DB.ExecContext(ctx, `CREATE TRIGGER reject_panel BEFORE INSERT ON odometer_readings
		BEGIN SELECT RAISE(ABORT, 'test reading failure'); END`); err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, update)
	if expenses := readBotExpenses(t, db.CarStore); len(expenses) != 2 || expenses[0].OdometerKm != nil {
		t.Fatalf("failed reading modified fuel entry: %+v", expenses)
	}
	if _, err := db.DB.ExecContext(ctx, "DROP TRIGGER reject_panel"); err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, update)
	responses := len(msg.sent)
	svc.HandleUpdate(ctx, update)
	if len(msg.sent) != responses || !strings.Contains(msg.lastMessage().Text, "к последней заправке") {
		t.Fatalf("unexpected confirmation: %+v", msg.sent)
	}
	expenses := readBotExpenses(t, db.CarStore)
	readings, err := db.Readings(ctx)
	if err != nil || len(expenses) != 2 || expenses[0].OdometerKm == nil || *expenses[0].OdometerKm != 84700 ||
		len(readings) != 2 || readings[0].ExpenseID == nil || *readings[0].ExpenseID != expenses[0].ID ||
		readings[0].CreatedBy == nil || readings[0].CreatedBy.ID != db.scope.UserID {
		t.Fatalf("expenses %+v, readings %+v, err %v", expenses, readings, err)
	}
	car, items, err := db.Maintenance(ctx, "2026-12-11")
	if err != nil || car.OdometerKm != 84700 || car.FuelStats.AvgLitersPer100Km == nil ||
		*car.FuelStats.AvgLitersPer100Km != 8 || len(items) != 1 || items[0].Status != domain.MaintenanceOverdue {
		t.Fatalf("car %+v, maintenance %+v, err %v", car, items, err)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatalf("dashboard photo saved to uploads: %v", err)
	}
}

func TestDashboardWithoutOCRSuggestsText(t *testing.T) {
	t.Parallel()
	svc, db, msg, _ := setupBotTest(t)
	svc.HandleUpdate(t.Context(), panelUpdate(msg, 178, "одометр"))
	if !strings.Contains(msg.lastMessage().Text, "пробег 84 720") || len(readBotExpenses(t, db.CarStore)) != 0 {
		t.Fatalf("unexpected reply: %s", msg.lastMessage().Text)
	}
}

func TestDashboardStandaloneAndRejectedReadingsLeaveDraftIntact(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, dir := setupBotTest(t)
	svc.HandleUpdate(ctx, textUpdate(777, 777, "мойка"))
	before, err := db.account.TelegramState(ctx, 777)
	if err != nil || before.Mode == domain.ChatModeIdle {
		t.Fatal("missing draft", err)
	}
	for i, tc := range []struct{ caption, ocr, want string }{
		{"Пробег", "84 720", "Пробег записан"},
		{"", "84 700 км", "Пробег не изменил"},
		{"", "ODO 84 720 km", "Пробег не изменил"},
		{"", "TRIP A 9500 km", "Не удалось прочитать"},
		{"", "ODO 85000\nODO 91000", "Не удалось прочитать"},
		{"одометр", "", "Не удалось прочитать"},
	} {
		svc.SetIntake(intake.NewEngine(transcript(tc.ocr), nil, nil))
		u := panelUpdate(msg, 100+i, tc.caption)
		svc.HandleUpdate(ctx, u)
		if !strings.Contains(msg.lastMessage().Text, tc.want) {
			t.Errorf("reply for %q = %s", tc.ocr, msg.lastMessage().Text)
		}
	}
	after, err := db.account.TelegramState(ctx, 777)
	if err != nil || before.Mode != after.Mode || before.DraftJSON != after.DraftJSON || after.PendingFilePath != nil {
		t.Fatalf("changed draft: %+v, err %v", after, err)
	}
	readings, err := db.Readings(ctx)
	if err != nil || len(readings) != 1 || readings[0].OdometerKm != 84720 || readings[0].ExpenseID != nil ||
		len(readBotExpenses(t, db.CarStore)) != 0 {
		t.Fatalf("unexpected records: %+v, err %v", readings, err)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatalf("dashboard photo saved to uploads: %v", err)
	}
}

func TestReceiptAddressDoesNotChangeMileage(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	if _, _, err := db.CreateReading(ctx, 84000, "2026-12-10"); err != nil {
		t.Fatal(err)
	}
	svc.SetIntake(intake.NewEngine(transcript("КАССОВЫЙ ЧЕК\nАДРЕС 100 км\nБензин 40 л 2500\nИТОГО 2500 ₽"), nil, nil))
	svc.HandleUpdate(ctx, panelUpdate(msg, 158, ""))
	entries := readBotExpenses(t, db.CarStore)
	car, err := db.Car(ctx)
	if err != nil || car.OdometerKm != 84000 || len(entries) != 1 || entries[0].Amount != 250000 ||
		entries[0].OdometerKm != nil || entries[0].AttachmentCount != 1 {
		t.Fatalf("receipt %+v, car %+v, reply %q, err %v", entries, car, msg.lastMessage().Text, err)
	}
}

func TestDashboardNeverEditsAnotherAuthorsOrOlderFill(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	other, err := db.account.EnsureUserWithDefaultCar(ctx, 778, "Другой водитель")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.account.GrantWhitelist(ctx, 777); err != nil {
		t.Fatal(err)
	}
	invite, _, err := db.account.CreateFamilyInvite(ctx, db.scope.UserID, db.scope.CarID, "dashboard")
	if err != nil {
		t.Fatal(err)
	}
	_, code, _ := strings.Cut(invite.WithLinks("garage_bot").URL, "?start=fam_")
	if _, err := db.account.AdmitGarageMember(ctx, 778, "Другой водитель", code); err != nil {
		t.Fatal(err)
	}
	for i, author := range []domain.UserID{other.ID, db.scope.UserID, db.scope.UserID} {
		scope, err := db.account.AuthorizeCar(ctx, author, db.scope.CarID, store.PermRecord)
		if err != nil {
			t.Fatal(err)
		}
		fill, _, err := db.account.ForCar(scope).CreateExpenseWithTemplate(store.WithActor(ctx, author), domain.Expense{
			Category: domain.Fuel, Amount: 290000, Date: "2026-12-11", Source: domain.Manual,
		}, "", nil)
		if err != nil {
			t.Fatal(err)
		}
		caption := ""
		if i == 1 {
			if _, err := db.DB.ExecContext(ctx, "UPDATE expenses SET created_at = '2020-01-01T00:00:00Z' WHERE id = ?", fill.ID); err != nil {
				t.Fatal(err)
			}
		} else if i == 2 {
			caption = "одометр"
		}
		text := []string{"ODO 10200 km", "ODO 10300 km", "ODO 10400 km"}[i]
		svc.SetIntake(intake.NewEngine(transcript(text), nil, nil))
		svc.HandleUpdate(ctx, panelUpdate(msg, 141+i, caption))
		if got, err := db.ExpenseByID(ctx, fill.ID); err != nil || got.OdometerKm != nil {
			t.Fatalf("changed unrelated expense: %+v, err %v", got, err)
		}
	}
	if readings, err := db.Readings(ctx); err != nil || len(readings) != 3 {
		t.Fatalf("missing independent readings: %+v, err %v", readings, err)
	}
}

func TestDashboardAIRequiresClubAndVision(t *testing.T) {
	for _, tc := range []struct {
		name         string
		club, vision bool
	}{
		{name: "club with vision", club: true, vision: true},
		{name: "guest with vision", vision: true},
		{name: "club without vision", club: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			svc, db, msg, _ := setupBotTest(t)
			if tc.club {
				if err := db.account.GrantWhitelist(t.Context(), 777); err != nil {
					t.Fatal(err)
				}
			}
			if tc.vision {
				calls := mockBotAIProvider(t, svc, db, nil, func(json.RawMessage) {})
				defer func() {
					if calls.Load() != 0 {
						t.Fatal("upload called AI without consent")
					}
				}()
			}
			svc.HandleUpdate(t.Context(), panelUpdate(msg, 178, "одометр"))
			reply := msg.lastMessage()
			if (callbackForText(reply, refineWithAI) != "") != (tc.club && tc.vision) || !strings.Contains(reply.Text, "пробег 84 720") {
				t.Fatalf("unexpected fallback: %+v", reply)
			}
		})
	}
}

func TestDashboardAIConfirmation(t *testing.T) {
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	if err := db.account.GrantWhitelist(ctx, 777); err != nil {
		t.Fatal(err)
	}
	if _, _, err := db.CreateReading(ctx, 85000, "2026-12-10"); err != nil {
		t.Fatal(err)
	}

	var offset time.Duration
	fixedClock := svc.clock
	svc.clock = func() time.Time { return fixedClock().Add(offset) }
	calls := mockBotAIProvider(t, svc, db, ai.OdometerVisionResult{
		OdometerKm: 84720, Unit: "km", Confidence: "medium",
	}, func(payload json.RawMessage) {
		if !strings.Contains(string(payload), "data:image/jpeg;base64,") {
			t.Error("vision request is missing the prepared JPEG")
		}
	})

	svc.HandleUpdate(ctx, panelUpdate(msg, 178, "одометр"))
	expiring := callbackForText(msg.lastMessage(), refineWithAI)
	if expiring == "" {
		t.Fatal("missing AI button")
	}
	offset = ocrAITTL
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, expiring))
	if calls.Load() != 0 || !strings.Contains(msg.callbacks[len(msg.callbacks)-1], "устарела") {
		t.Fatal("expired button remained usable")
	}

	svc.HandleUpdate(ctx, panelUpdate(msg, 179, "одометр"))
	button := callbackForText(msg.lastMessage(), refineWithAI)
	svc.HandleUpdate(ctx, callbackUpdate(777, 778, button))
	if calls.Load() != 0 {
		t.Fatal("another chat could use the button")
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, button))
	reply := msg.lastMessage()
	confirm := callbackForText(reply, "Записать пробег")
	if confirm == "" || calls.Load() != 1 || !strings.Contains(reply.Text, "84 720") ||
		!strings.Contains(reply.Text, "Пробег меньше последнего записанного") {
		t.Fatalf("unexpected confirmation: %+v", reply)
	}
	readings, err := db.Readings(ctx)
	if err != nil || len(readings) != 1 {
		t.Fatalf("AI wrote a reading before confirmation: %+v, %v", readings, err)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, confirm))
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, confirm))
	readings, err = db.Readings(ctx)
	if err != nil || len(readings) != 2 || readings[0].OdometerKm != 84720 ||
		readings[0].CreatedBy == nil || readings[0].CreatedBy.ID != db.scope.UserID {
		t.Fatalf("unexpected readings after confirmation and replay: %+v, %v", readings, err)
	}
}

func TestDashboardAIInvalidResultReturnsToManualEntry(t *testing.T) {
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	if err := db.account.GrantWhitelist(ctx, 777); err != nil {
		t.Fatal(err)
	}
	calls := mockBotAIProvider(t, svc, db, ai.OdometerVisionResult{
		OdometerKm: 9_999_999, Unit: "mi", Confidence: "high",
	}, func(json.RawMessage) {})
	svc.HandleUpdate(ctx, panelUpdate(msg, 180, "одометр"))
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(msg.lastMessage(), refineWithAI)))
	if calls.Load() != 1 || !strings.Contains(msg.lastMessage().Text, "пробег 84 720") ||
		callbackForText(msg.lastMessage(), "Записать пробег") != "" {
		t.Fatalf("out-of-range mileage prompted for confirmation: %+v", msg.lastMessage())
	}
}
