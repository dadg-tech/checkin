package httpapi_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/pilot"
	"checkin/server/internal/store"
	"checkin/server/internal/storetest"
)

func TestPilotVisit(t *testing.T) {
	t.Parallel()
	start := time.Now().UTC().Truncate(24 * time.Hour).Add(25 * time.Hour)
	dir := t.TempDir()
	// synctest.Test isolates timers in a fake-clock bubble, which forbids TCP socket timers from pgx.
	db := storetest.OpenSQLite(t, filepath.Join(dir, "pilot.sqlite"))
	identity := auth.New(db, devConfig())
	defer identity.Close()
	synctest.Test(t, func(t *testing.T) {
		time.Sleep(time.Until(start))
		ctx := t.Context()
		partners, err := pilot.ParsePartners(`[
   {"id":"service","kind":"service","telegramId":112233,"name":"Сервис","address":"Казань, 1"},
   {"id":"shop","kind":"shop","telegramId":223344,"name":"Магазин","address":"Казань, 2"},
   {"id":"second","kind":"service","telegramId":334455,"name":"СТО","address":"Казань, 3"}
  ]`)
		if err != nil {
			t.Fatal(err)
		}
		svc, shop, second := partners[0], partners[1], partners[2]
		if err = db.BindPartners(ctx, partners, 10); err != nil {
			t.Fatal(err)
		}
		renamed := svc
		renamed.TelegramID++
		if err = db.BindPartners(ctx, []pilot.Partner{renamed}, 10); err == nil {
			t.Fatal("reassigned old requests")
		}
		api := httpapi.New(db, identity, httpapi.Config{DataDir: dir, Partners: partners})
		owner := loginAs(t, api, 101)
		path := fmt.Sprintf("%s/%d", carsPath, listCars(t, api, owner)[0].ID)
		car := response[struct {
			PilotEnabled bool `json:"pilotEnabled"`
		}](t, request(api, "GET", path, "", owner), 200)
		if !car.PilotEnabled {
			t.Fatal("configured partners unavailable to car owner")
		}
		call := func(method, endpoint string, body any, headers ...string) *httptest.ResponseRecorder {
			t.Helper()
			raw, err := json.Marshal(body)
			if err != nil {
				t.Fatal(err)
			}
			return request(api, method, path+endpoint, string(raw), owner, headers...)
		}
		requireStatus(t, request(api, "GET", path+"/pilot", "", nil), 401)
		requireStatus(t, request(api, "GET", path+"/pilot", "", loginAs(t, api, 102)), 404)
		item := response[domain.MaintenanceItem](t, call("POST", "/maintenance", map[string]any{"title": "Замена масла", "kind": "service", "intervalMonths": 12, "dueDate": pilot.Now()[:10]}), 201)
		stock := response[domain.Supply](t, call("POST", "/supplies", map[string]any{"name": "Масло", "unit": "ml", "quantity": 1000, "location": "garage"}, "Idempotency-Key", "stock"), 201)
		draft := pilot.Draft{Kind: "maintenance", SourceID: item.ID, Partners: []string{"service", "unknown"}, Needs: []pilot.Need{{Name: "Масло", Quantity: 5000, Unit: "ml", SupplyID: stock.ID, FromStock: 1000}}}
		create := func(status int) pilot.Request {
			t.Helper()
			return response[pilot.Request](t, call("POST", "/pilot", draft, "Idempotency-Key", "test"), status)
		}
		requireStatus(t, call("POST", "/pilot", draft, "Idempotency-Key", "test"), 400)
		draft.Partners = []string{svc.ID, shop.ID, second.ID}
		setReady := func(p pilot.Partner, id int, active bool) {
			t.Helper()
			if got, err := db.SetPartnerAvailability(ctx, p, id, active); err != nil || got != active {
				t.Fatalf("activation: %v %v", got, err)
			}
		}
		checkCatalog := func(n int) {
			t.Helper()
			board := response[pilot.Board](t, call("GET", "/pilot", nil), 200)
			if board.Partners == nil || len(board.Partners) != n {
				t.Fatalf("catalog: %+v", board.Partners)
			}
		}
		checkCatalog(0)
		setReady(shop, 1, true)
		checkCatalog(0)
		setReady(svc, 1, true)
		checkCatalog(2)
		requireStatus(t, call("POST", "/pilot", draft, "Idempotency-Key", "test"), 400)
		setReady(second, 1, true)
		checkCatalog(3)
		job := create(201)
		setReady(svc, 2, false)
		checkCatalog(2)
		requireStatus(t, call("POST", "/pilot", draft, "Idempotency-Key", "stale"), 400)
		if create(200).ID != job.ID {
			t.Fatal("duplicate request")
		}
		notices, err := db.PilotNotices(ctx)
		if err != nil || len(notices) != 3 {
			t.Fatalf("notices %+v %v", notices, err)
		}
		if err = db.FinishPilotNotice(ctx, notices[0].ID, true); err != nil {
			t.Fatal(err)
		}
		if notices, err = db.PilotNotices(ctx); err != nil || len(notices) != 2 {
			t.Fatalf("retry not deferred %+v %v", notices, err)
		}
		orders, err := db.PartnerRequests(ctx, shop)
		if err != nil || len(orders) != 1 || orders[0].SourceID != 0 || orders[0].Needs[0].SupplyID != 0 || orders[0].Needs[0].Quantity != 4000 {
			t.Fatalf("shop data %+v %v", orders, err)
		}
		visit := pilot.Offer{Slot: pilot.Now()[:10] + "T12:00", Labor: 250000, Turnkey: 890000}
		if err = db.PartnerOffer(ctx, pilot.Partner{ID: "outsider", Kind: "service"}, job.ID, visit, 1); !errors.Is(err, store.ErrNotFound) {
			t.Fatalf("private request leaked: %v", err)
		}
		for range 2 {
			if err = db.PartnerOffer(ctx, svc, job.ID, visit, 1); err != nil {
				t.Fatal(err)
			}
		}
		parts := pilot.Offer{Slot: pilot.Now()[:10] + "T10:00", Delivery: 30000, Parts: []pilot.Part{{Index: 0, SKU: "OIL", Price: 400000, Compatible: true}}}
		if err = db.PartnerOffer(ctx, shop, job.ID, parts, 1); err != nil {
			t.Fatal(err)
		}
		if err = db.PartnerOffer(ctx, shop, job.ID, parts, 2); !errors.Is(err, pilot.ErrConflict) {
			t.Fatalf("second shop bid: %v", err)
		}
		board := call("GET", "/pilot", nil)
		if strings.Contains(board.Body.String(), "112233") {
			t.Fatal("partner telegram id disclosed")
		}
		current := response[pilot.Board](t, board, 200).Requests[0]
		if len(current.Offers) != 2 || len(current.Options) != 2 || current.Options[0].Total != 680000 {
			t.Fatalf("board %+v", current)
		}
		action := func(cmd string, body any) *httptest.ResponseRecorder {
			return call("POST", fmt.Sprintf("/pilot/%d/%s", job.ID, cmd), body)
		}
		requireStatus(t, action("book", current.Options[0]), 200)
		if orders, err = db.PartnerRequests(ctx, second); err != nil || len(orders) != 0 {
			t.Fatalf("unselected service %+v %v", orders, err)
		}
		if orders, err = db.PartnerRequests(ctx, shop); err != nil || len(orders) != 1 || len(orders[0].Offers) != 1 || orders[0].Booking.Total != 0 || orders[0].DeliveryTo != "Сервис, Казань, 1" {
			t.Fatalf("competitor prices %+v %v", orders, err)
		}
		report := pilot.Report{Date: pilot.Now()[:10], Amount: 255000, WarrantyMonths: 6, Details: "Масло заменено"}
		if err = db.PartnerReport(ctx, svc, job.ID, report, 2); err == nil {
			t.Fatal("premature report")
		}
		time.Sleep(11 * time.Hour)
		if err = db.PartnerReport(ctx, second, job.ID, report, 2); !errors.Is(err, pilot.ErrConflict) {
			t.Fatal("wrong service")
		}
		if err = db.PartnerReport(ctx, svc, job.ID, report, 2); err != nil {
			t.Fatal(err)
		}
		if logs := response[itemsResponse[domain.ServiceLog]](t, call("GET", "/service-logs", nil), 200); len(logs.Items) > 0 {
			t.Fatal("logged before confirmation")
		}
		confirm := pilot.Confirm{Report: report, Supplies: []domain.SupplyUse{{SupplyID: stock.ID, Quantity: 1000}}}
		requireStatus(t, action("reject", confirm), 200)
		report.Amount++
		if err = db.PartnerReport(ctx, svc, job.ID, report, 3); err != nil {
			t.Fatal(err)
		}
		requireStatus(t, action("reject", confirm), 409)
		requireStatus(t, action("confirm", confirm), 409)
		confirm.Report = report
		requireStatus(t, action("confirm", confirm), 409)
		confirm.AcceptChanges = true
		for range 2 {
			requireStatus(t, action("confirm", confirm), 200)
		}
		logs := response[itemsResponse[domain.ServiceLog]](t, call("GET", "/service-logs", nil), 200).Items
		if len(logs) != 1 || *logs[0].Amount != 685001 || len(logs[0].Supplies) != 1 {
			t.Fatalf("visit %+v", logs)
		}
		requireSummary(t, call("GET", "/summary?period=all", nil), 685001, 1, 0, 0)
		plan := response[domain.MaintenanceOverview](t, call("GET", "/maintenance", nil), 200).Items
		if len(plan) != 1 || plan[0].ID != item.ID || plan[0].DueDate == nil || *plan[0].DueDate != domain.AddCalendarMonths(report.Date, 12) {
			t.Fatalf("next service after confirmation = %+v", plan)
		}
		warranties := response[itemsResponse[domain.Warranty]](t, call("GET", "/warranties", nil), 200).Items
		if len(warranties) != 1 || warranties[0].ServiceLogID == nil || *warranties[0].ServiceLogID != logs[0].ID || warranties[0].EndDate != domain.AddCalendarMonths(report.Date, 6) {
			t.Fatalf("warranty after confirmation = %+v", warranties)
		}
		if stock := response[itemsResponse[domain.Supply]](t, call("GET", "/supplies", nil), 200).Items; len(stock) != 0 {
			t.Fatalf("unexpected supplies after using the last litre = %+v", stock)
		}
	})
}

func TestPilotOwnerPreviewAndAgreement(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	f := openGarage(t, dir, devConfig(), "")
	identity := auth.New(f.db, devConfig())
	defer identity.Close()
	service := pilot.Partner{ID: "service", Kind: "service", Name: "СТО", Address: "Казань", TelegramID: 701}
	if err := f.db.BindPartners(t.Context(), []pilot.Partner{service}, 10); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.SetPartnerAvailability(t.Context(), service, 1, true); err != nil {
		t.Fatal(err)
	}
	api := httpapi.New(f.db, identity, httpapi.Config{DataDir: dir, Partners: []pilot.Partner{service}})
	owner, editor := loginAs(t, api, 7011), loginAs(t, api, 7012)
	carID := listCars(t, api, owner)[0].ID
	grantCarEditor(t, f, carID, 7011, 7012)
	path := carPath(carID)
	other := carPath(listCars(t, api, loginAs(t, api, 7013))[0].ID)
	requireStatus(t, request(api, "GET", path+"/pilot", "", editor), 403)
	if strings.Contains(request(api, "GET", path, "", editor).Body.String(), "pilotEnabled") {
		t.Fatal("editor was offered access to the pilot")
	}
	const title = "Ремонт тормозов"
	issue := response[domain.CarIssue](t, request(api, "POST", path+"/issues", `{"title":"Ремонт тормозов"}`, owner), 201)
	car := response[domain.Car](t, request(api, "GET", path, "", owner), 200)
	draft := pilot.Draft{
		Kind: "issue", SourceID: issue.ID, Scope: "Заменить колодки", Note: "Утром",
		Partners: []string{service.ID}, Needs: []pilot.Need{}, ExpectedVehicle: strings.TrimSpace(car.Name + " " + car.Spec), ExpectedTitle: title,
	}
	create := func(want int) pilot.Request {
		t.Helper()
		raw, err := json.Marshal(draft)
		if err != nil {
			t.Fatal(err)
		}
		w := request(api, "POST", path+"/pilot", string(raw), owner, "Idempotency-Key", "repair")
		requireStatus(t, w, want)
		if want == 201 {
			return response[pilot.Request](t, w, want)
		}
		return pilot.Request{}
	}

	preview := draft
	draft.ExpectedVehicle = "Старая машина"
	create(409)
	draft = preview
	draft.ExpectedTitle = "Другая работа"
	create(409)
	draft = preview
	draft.Scope = strings.Repeat("а", 301)
	create(400)
	if notices, err := f.db.PilotNotices(t.Context()); err != nil || len(notices) != 0 {
		t.Fatalf("premature notices: %+v %v", notices, err)
	}
	draft = preview
	raw, _ := json.Marshal(draft)
	requireStatus(t, request(api, "POST", path+"/pilot", string(raw), editor, "Idempotency-Key", "editor"), 403)
	off := httpapi.New(f.db, identity, httpapi.Config{DataDir: dir})
	requireStatus(t, request(off, "POST", path+"/pilot", string(raw), owner, "Idempotency-Key", "off"), 400)
	job := create(201)
	action := fmt.Sprintf("/pilot/%d/", job.ID)
	for _, name := range []string{"book", "agree", "cancel", "reject", "confirm"} {
		requireStatus(t, request(api, "POST", path+action+name, "{}", editor), 403)
		requireStatus(t, request(api, "POST", other+action+name, "{}", owner), 404)
	}
	o := pilot.Offer{Slot: domain.AddCalendarDays(pilot.Now()[:10], 1) + "T10:00", Turnkey: 4000000}
	if err := f.db.PartnerOffer(t.Context(), service, job.ID, o, 10); err != nil {
		t.Fatal(err)
	}
	current := func() pilot.Request {
		t.Helper()
		return response[pilot.Board](t, request(api, "GET", path+"/pilot", "", owner), 200).Requests[0]
	}
	choice, _ := json.Marshal(current().Options[0])
	requireStatus(t, request(api, "POST", path+action+"book", string(choice), owner), 200)
	change := pilot.Revision{ID: 11, Amount: 4100000, Details: "Заменить колодки и датчик"}
	if err := f.db.PartnerRevise(t.Context(), service, job.ID, change, change.ID); err != nil {
		t.Fatal(err)
	}
	if pending := current(); pending.Revision == nil || *pending.Revision != change || pending.Agreement != nil {
		t.Fatalf("pending revision: %+v", pending)
	}
	agree := func(revision pilot.Revision, status int) {
		t.Helper()
		data, _ := json.Marshal(map[string]pilot.Revision{"revision": revision})
		requireStatus(t, request(api, "POST", path+action+"agree", string(data), owner), status)
	}
	stale := change
	stale.ID--
	agree(stale, 409)
	stale = change
	stale.Details = "другой состав"
	agree(stale, 409)
	for range 2 {
		agree(change, 200)
	}
	if agreed := current(); agreed.Agreement == nil || *agreed.Agreement != change || agreed.Revision != nil || agreed.Booking.Total != o.Turnkey {
		t.Fatalf("lost quote or agreement: %+v", agreed)
	}
	notices, err := f.db.PilotNotices(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	var agreed int
	for _, n := range notices {
		if n.Event == "agreed" && n.Partner == service.ID {
			agreed++
		}
		if n.Event == "revision" {
			t.Fatal("owner will be prompted for a stale revision")
		}
	}
	if agreed != 1 {
		t.Fatalf("unexpected agreement notifications: %+v", notices)
	}
	if err := f.db.PartnerRevise(t.Context(), service, job.ID, change, 12); err != nil {
		t.Fatal(err)
	}
	agree(change, 409)
	requireStatus(t, request(api, "POST", path+action+"cancel", "{}", owner), 200)
	if cancelled := current(); cancelled.State != "cancelled" || cancelled.Revision != nil {
		t.Fatalf("pending changes after cancellation: %+v", cancelled)
	}
}
