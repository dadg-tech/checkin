package botchat

import (
	"net/url"
	"strings"
	"testing"

	"checkin/server/internal/access"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func TestTelegramPartsApp(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, configured, base, wantWebApp, wantURL string
	}{
		{name: "default", wantWebApp: "https://garage.example/parts/"},
		{name: "fallback drops query and fragment", base: "https://garage.example/checkin?car=1HGCM82633A000000#saved",
			wantWebApp: "https://garage.example/checkin/parts/"},
		{name: "fallback drops empty query", base: "https://garage.example/?#", wantWebApp: "https://garage.example/parts/"},
		{name: "fallback rejects VIN", base: "https://garage.example/1HGCM82633A000000/"},
		{name: "fallback rejects encoded VIN", base: "https://garage.example/%2531HGCM82633A000000/"},
		{name: "fallback rejects HTTP", base: "http://garage.example/"},
		{name: "configured web app", configured: "https://shop.example/parts/", wantWebApp: "https://shop.example/parts/"},
		{name: "Telegram direct link", configured: "https://t.me/checkin_bot/parts", wantURL: "https://t.me/checkin_bot/parts"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			svc, _, messenger, _ := setupBotTest(t)
			svc.SetPartsAppURL(tc.configured)
			if tc.base != "" {
				base, err := url.Parse(tc.base)
				if err != nil {
					t.Fatal(err)
				}
				svc.publicURL = base
			}
			svc.HandleUpdate(t.Context(), textUpdate(777, 777, "/parts"))
			msg := messenger.lastMessage()
			if tc.wantWebApp == "" && tc.wantURL == "" {
				if len(msg.Buttons) != 0 || !strings.Contains(msg.Text, "пока недоступен") {
					t.Fatalf("expected unavailable Parts app, got %+v", msg)
				}
				return
			}
			if len(msg.Buttons) != 1 || len(msg.Buttons[0]) != 1 {
				t.Fatalf("expected one Parts button, got %+v", msg)
			}
			button := msg.Buttons[0][0]
			if button.WebAppURL != tc.wantWebApp || button.URL != tc.wantURL {
				t.Fatalf("Parts button = %+v, want web app %q or URL %q", button, tc.wantWebApp, tc.wantURL)
			}
		})
	}
}

func TestTelegramPartsCart(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, garage, messenger, _ := setupBotTest(t)
	const paste = "/parts\nExist\nATE | 13.0460-7294.2 | Колодки <передние> | 1 | 6 890\nФильтр 200 ₽"
	for _, messageID := range []int{101, 101, 102} {
		update := textUpdate(777, 777, paste)
		update.Message.ID = messageID
		svc.HandleUpdate(ctx, update)
	}
	reply := messenger.lastMessage()
	if !reply.HTML || !strings.Contains(reply.Text, "Колодки &lt;передние&gt;") ||
		!strings.Contains(reply.Text, "без артикула: 1") {
		t.Fatalf("reply = %+v", reply)
	}
	plan, err := garage.PartsPlan(ctx)
	if err != nil || len(plan) != 1 || plan[0].SKU != "13.0460-7294.2" || plan[0].Zone != "brakes" {
		t.Fatalf("plan = %+v, err = %v", plan, err)
	}

	svc.SetAccess(access.NewGate(garage.account, access.Config{OwnerTelegramID: 1}))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/parts Bosch | 1234 | Фильтр | 1 | 200"))
	if reply := messenger.lastMessage().Text; !strings.Contains(reply, "только для просмотра") {
		t.Fatal(reply)
	}
	plan, err = garage.PartsPlan(ctx)
	if err != nil || len(plan) != 1 {
		t.Fatalf("read-only plan = %+v, err = %v", plan, err)
	}
}

func TestTelegramPartsCartRejectsFamilyEditor(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, garage, messenger, shared, _ := setupFamilyBot(t)
	svc.HandleUpdate(ctx, textUpdate(811, 811, "/parts Bosch | 1234 | Фильтр | 1 | 200"))
	if reply := messenger.lastMessage().Text; !strings.Contains(reply, "только владелец") {
		t.Fatal(reply)
	}
	ownerCar := garage.account.ForCar(domain.CarScope{UserID: garage.scope.UserID, CarID: shared.ID})
	plan, err := ownerCar.PartsPlan(ctx)
	if err != nil || len(plan) != 0 {
		t.Fatalf("shared plan = %+v, err = %v", plan, err)
	}
}

func TestTelegramPartsCartRetriesAfterMCPEdit(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, garage, messenger, _ := setupBotTest(t)
	importCart := func(messageID int) {
		t.Helper()
		update := textUpdate(777, 777, "/parts\nATE | 13.0460-7294.2 | Колодки | 1 | 6 890")
		update.Message.ID = messageID
		svc.HandleUpdate(ctx, update)
		if reply := messenger.lastMessage().Text; !strings.Contains(reply, "Деталей в плане покупки: 1") || strings.Contains(reply, "Не удалось сохранить") {
			t.Fatal(reply)
		}
	}

	importCart(101)
	plan, err := garage.PartsPlan(ctx)
	if err != nil || len(plan) != 1 {
		t.Fatalf("initial plan = %+v, err = %v", plan, err)
	}
	originalID := plan[0].ID
	if _, _, err := garage.MCPUpdatePart(ctx, originalID, store.MCPPartPatch{SKU: new("EDITED")}, "edit-cart-part"); err != nil {
		t.Fatal(err)
	}

	importCart(102)
	importCart(103)
	plan, err = garage.PartsPlan(ctx)
	if err != nil || len(plan) != 2 {
		t.Fatalf("plan after retries = %+v, err = %v", plan, err)
	}
	for _, part := range plan {
		wantSKU := "13.0460-7294.2"
		if part.ID == originalID {
			wantSKU = "EDITED"
		}
		if part.SKU != wantSKU {
			t.Fatalf("part = %+v, want SKU %q", part, wantSKU)
		}
	}
}
