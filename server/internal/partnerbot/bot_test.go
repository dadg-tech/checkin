package partnerbot

import (
	"context"
	"strings"
	"testing"
	"unicode/utf16"

	"checkin/server/internal/pilot"
	"github.com/go-telegram/bot/models"
)

type fakeRepo struct {
	list                []pilot.Request
	partner             pilot.Partner
	requestID, updateID int64
	offer               pilot.Offer
	revision            pilot.Revision
	declined            bool
	report              pilot.Report
	err                 error
}

func (repo *fakeRepo) SetPartnerAvailability(_ context.Context, p pilot.Partner, _ int, active bool) (bool, error) {
	repo.partner = p
	return active, repo.err
}

func (repo *fakeRepo) PartnerRequests(_ context.Context, p pilot.Partner) ([]pilot.Request, error) {
	repo.partner = p
	return repo.list, repo.err
}
func (repo *fakeRepo) PartnerOffer(_ context.Context, p pilot.Partner, id int64, o pilot.Offer, update int64) error {
	repo.partner, repo.requestID, repo.updateID, repo.offer = p, id, update, o
	return repo.err
}
func (repo *fakeRepo) PartnerReport(_ context.Context, p pilot.Partner, id int64, r pilot.Report, update int64) error {
	repo.partner, repo.requestID, repo.updateID, repo.report = p, id, update, r
	return repo.err
}
func (repo *fakeRepo) PartnerRevise(_ context.Context, p pilot.Partner, id int64, r pilot.Revision, update int64) error {
	repo.partner, repo.requestID, repo.updateID, repo.revision = p, id, update, r
	return repo.err
}
func (repo *fakeRepo) PartnerDecline(_ context.Context, p pilot.Partner, id, update int64) error {
	repo.partner, repo.requestID, repo.updateID, repo.declined = p, id, update, true
	return repo.err
}

var (
	service = pilot.Partner{ID: "svc", Kind: "service", TelegramID: 73}
	care    = pilot.Partner{ID: "care", Kind: "care", TelegramID: 74}
	shop    = pilot.Partner{ID: "shop", Kind: "shop", TelegramID: 75}
)

func message(p pilot.Partner, text string) *models.Update {
	return &models.Update{ID: 128, Message: &models.Message{Chat: models.Chat{ID: p.TelegramID, Type: models.ChatTypePrivate}, From: &models.User{ID: p.TelegramID}, Text: text}}
}

func runUpdate(t *testing.T, repo *fakeRepo, u *models.Update) string {
	t.Helper()
	b, err := New("1234:test", []pilot.Partner{service, care, shop}, repo)
	if err != nil {
		t.Fatal(err)
	}
	var replies []string
	b.handle(t.Context(), u, func(_ context.Context, chatID int64, text, template string) error {
		if chatID != u.Message.From.ID {
			t.Fatalf("reply to %d", chatID)
		}
		replies = append(replies, text, template)
		return nil
	})
	return strings.Join(replies, "\n")
}

func TestPrivateAllowlist(t *testing.T) {
	t.Parallel()
	for _, change := range []func(*models.Message){
		func(m *models.Message) { m.Chat.Type = models.ChatTypeGroup },
		func(m *models.Message) { m.Chat.ID = 88 },
		func(m *models.Message) { m.From.ID, m.Chat.ID = 99, 99 },
		func(m *models.Message) { m.From.IsBot = true },
		func(m *models.Message) { m.ForwardOrigin = &models.MessageOrigin{} },
		func(m *models.Message) { m.From = nil },
	} {
		u := message(service, "/requests")
		change(u.Message)
		repo := &fakeRepo{}
		if text := runUpdate(t, repo, u); text != "" || repo.partner.ID != "" {
			t.Errorf("unexpected access for %+v", u.Message)
		}
	}
	if _, err := New("1234:test", []pilot.Partner{shop, shop}, &fakeRepo{}); err == nil {
		t.Fatal("duplicate Telegram user accepted")
	}
}

func TestPartnersSendOfferAndReport(t *testing.T) {
	t.Parallel()
	repo := &fakeRepo{}
	text := runUpdate(t, repo, message(service, "/offer 42 2026-12-20T14:30 2500,99 11900 Замена масла"))
	if !strings.Contains(text, "отправлено") || repo.partner != service || repo.requestID != 42 || repo.updateID != 128 || repo.offer.Labor != 250099 || repo.offer.Turnkey != 1190000 || repo.offer.Details != "Замена масла" {
		t.Fatalf("%+v %s", repo, text)
	}
	runUpdate(t, repo, message(care, "/care 7 2026-12-20T15:00 4200 10 4 Комплексная мойка"))
	if repo.partner != care || repo.offer.Visits != 4 || repo.offer.Discount != 10 || repo.offer.Turnkey != 420000 {
		t.Fatalf("%+v", repo)
	}
	runUpdate(t, repo, message(care, "/care 8 2026-12-20T15:00 0 0 1"))
	if repo.requestID != 8 || repo.offer.Turnkey != 0 || repo.offer.Visits != 1 {
		t.Fatalf("%+v", repo)
	}
	runUpdate(t, repo, message(shop, "/parts 42 2026-12-19T12:00 300 проверено\n1 оригинал A123 5400\n1 аналог B456 790.05"))
	if repo.partner != shop || repo.offer.Delivery != 30000 || len(repo.offer.Parts) != 2 || !repo.offer.Parts[0].Original || repo.offer.Parts[1] != (pilot.Part{Index: 0, SKU: "B456", Compatible: true, Price: 79005}) {
		t.Fatalf("%+v", repo)
	}
	text = runUpdate(t, repo, message(service, "/report 42 2026-12-20 2500 6 Заменили масло и фильтр"))
	if !strings.Contains(text, "на подтверждение") || repo.partner != service || repo.report != (pilot.Report{Date: "2026-12-20", Amount: 250000, WarrantyMonths: 6, Details: "Заменили масло и фильтр"}) {
		t.Fatalf("%+v %s", repo, text)
	}
}

func TestChangeAndDeclineCommands(t *testing.T) {
	t.Parallel()
	repo := &fakeRepo{}
	text := runUpdate(t, repo, message(service, "/revise 52 8400,20 Замена масла и фильтра"))
	if !strings.Contains(text, "дождитесь") || repo.requestID != 52 || repo.updateID != 128 || repo.partner != service ||
		repo.revision.Amount != 840020 || repo.revision.Details != "Замена масла и фильтра" {
		t.Fatalf("%+v %s", repo, text)
	}
	for _, p := range []pilot.Partner{shop, care, service} {
		repo := &fakeRepo{}
		text = runUpdate(t, repo, message(p, "/decline 53"))
		if !strings.Contains(text, "Отказ") || !repo.declined || repo.partner != p || repo.requestID != 53 || repo.updateID != 128 {
			t.Fatalf("%+v %s", repo, text)
		}
	}
}

func TestTurnkeyLaborBreakdown(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		details string
		labor   int64
	}{
		{"С фильтром", 0},
		{"работа=10000,50 С фильтром", 1000050},
		{"работа=40000 С фильтром", 4000000},
	} {
		repo := &fakeRepo{}
		text := runUpdate(t, repo, message(service, "/offer 42 2026-12-20T14:30 8000 40000 "+tc.details))
		if !strings.Contains(text, "отправлено") || repo.offer.Labor != 800000 || repo.offer.Turnkey != 4000000 ||
			repo.offer.TurnkeyLabor != tc.labor || repo.offer.Details != "С фильтром" {
			t.Errorf("%+v %s", repo.offer, text)
		}
	}
}

func TestMalformedAndWrongRoleCommands(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		partner pilot.Partner
		text    string
	}{
		{shop, "/report 42 2026-12-20 2500 6 Работы"},
		{shop, "/revise 42 2500 Работы"},
		{care, "/revise 42 2500 Работы"},
		{service, "/revise 42 2500"},
		{service, "/revise 42 2500.999 Работы"},
		{service, "/decline 42 43"},
		{shop, "/offer 42 2026-12-20T14:30 2500 11900"},
		{service, "/offer 42 2026-12-20T14:30 2500.111 11900"},
		{service, "/offer 42 2026-12-20T14:30 8000 40000 работа=0"},
		{service, "/offer 42 2026-12-20T14:30 8000 40000 работа=неизвестно"},
		{service, "/offer 42 2026-12-20T14:30 8000 40000 работа=40000,01"},
		{service, "/offer 42 2026-12-20T14:30 8000 0 работа=500"},
		{service, "/report 42 2026-12-20 2500 -1 Работы"},
		{shop, "/parts 42 2026-12-19T12:00 300\n1 оригинал A123 5400"},
		{shop, "/parts 42 2026-12-19T12:00 300 проверено\n1 оригинал A123 5400\n2 аналог B456 5 800"},
	} {
		repo := &fakeRepo{}
		if text := runUpdate(t, repo, message(tc.partner, tc.text)); repo.requestID != 0 || text == "" {
			t.Errorf("unexpected command %q: %+v %s", tc.text, repo, text)
		}
	}
}

func TestRequestCards(t *testing.T) {
	t.Parallel()
	r := pilot.Request{ID: 27, Title: "Масло", Vehicle: "BMW", Draft: pilot.Draft{Needs: []pilot.Need{
		{Name: "Фильтр", Quantity: 1, FromStock: 1, Unit: "pcs"},
		{Name: "Масло", Quantity: 5000, FromStock: 1000, Unit: "ml"},
	}}}
	repo := &fakeRepo{list: []pilot.Request{r}}
	text := runUpdate(t, repo, message(shop, "/requests"))
	if strings.Contains(text, "Фильтр") || !strings.Contains(text, "2. Масло · 4000 мл") || !strings.Contains(text, "/parts 27") {
		t.Fatal(text)
	}
	r.Offers = []pilot.Offer{{ID: 8, Partner: shop, Slot: "2025-01-01T10:00"}, {ID: 1, Partner: service, Labor: 10000, Slot: "2026-12-20T14:30"}, {ID: 2, Partner: shop, Slot: "2026-12-19T12:00"}}
	r.Booking = &pilot.Option{OfferID: 1, Mode: "basket", Total: 999999, Purchases: []pilot.Purchase{
		{OfferID: 2, Part: pilot.Part{Index: 1, SKU: "A123"}},
		{OfferID: 3, Part: pilot.Part{Index: 0, SKU: "Чужой"}},
	}}
	r.State = "booked"
	r.Scope = "Замена масла"
	repo.list = []pilot.Request{r}
	text = runUpdate(t, repo, message(shop, "/requests"))
	if strings.Contains(text, "2025-01-01") || strings.Contains(text, "Чужой") || strings.Contains(text, "/report") || !strings.Contains(text, "A123 · 4000 мл") {
		t.Fatal(text)
	}
	text = runUpdate(t, repo, message(service, "/requests"))
	if strings.Contains(text, "A123") || strings.Contains(text, "999") || !strings.Contains(text, "/report 27") || !strings.Contains(text, "14:30") || !strings.Contains(text, r.Scope) {
		t.Fatal(text)
	}
	change := &pilot.Revision{ID: 1, Amount: 230000, Details: "Добавили фильтр"}
	r.Revision = change
	text, template := card(service, r)
	if !strings.Contains(text, "На согласовании") || !strings.Contains(text, change.Details) || template != "" {
		t.Fatal(text, template)
	}
	r.Agreement, r.Revision = change, nil
	text, template = card(service, r)
	if !strings.Contains(text, "Согласовано") || !strings.Contains(text, change.Details) || !strings.Contains(template, "/report 27") {
		t.Fatal(text, template)
	}
	if text, _ = card(shop, r); strings.Contains(text, change.Details) {
		t.Fatal(text)
	}
	repo.err = pilot.ErrConflict
	text = runUpdate(t, repo, message(service, "/report 27 2026-12-20 2500 6 Работы"))
	if strings.Contains(text, "отправлен") || !strings.Contains(text, "изменилась") {
		t.Fatal(text)
	}
}

func TestReadyRequiresDirectCommand(t *testing.T) {
	t.Parallel()
	for _, cmd := range []string{"/start", "/ready extra", "/ready", "/pause"} {
		repo := &fakeRepo{}
		u := message(service, cmd)
		u.Message.ID = 1
		if cmd == "/ready" {
			u.Message.Chat.Type = models.ChatTypeGroup
		}
		text := runUpdate(t, repo, u)
		if cmd == "/pause" {
			if repo.partner != service || !strings.Contains(text, "отключены") {
				t.Fatal(text)
			}
		} else if repo.partner.ID != "" {
			t.Fatalf("unexpected activation via %s", cmd)
		}
	}
}

func TestLongRequestCard(t *testing.T) {
	t.Parallel()
	r := pilot.Request{ID: 31, Title: "ТО", Vehicle: "Авто"}
	for range 12 {
		r.Needs = append(r.Needs, pilot.Need{Name: strings.Repeat("🚗", 120), Quantity: 1, Unit: "pcs"})
	}
	r.Note = strings.Repeat("🚙", 500)
	r.Scope = strings.Repeat("🚙", 300)
	b, err := New("123:test", []pilot.Partner{service}, &fakeRepo{list: []pilot.Request{r}})
	if err != nil {
		t.Fatal(err)
	}
	var body strings.Builder
	var template string
	b.handle(t.Context(), message(service, "/requests"), func(_ context.Context, _ int64, part, button string) error {
		if template != "" || len(utf16.Encode([]rune(part))) > 4096 {
			t.Fatal("invalid message split")
		}
		template = button
		body.WriteString(part)
		return nil
	})
	if text, want := card(service, r); text != body.String() || want != template {
		t.Fatal("lost part of the card or the template")
	}
}
