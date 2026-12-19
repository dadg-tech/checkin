package store

import (
	"errors"
	"slices"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/pilot"
)

func TestPilotPartnerWithdrawals(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 11)
	first, shop := testPartners[0], testPartners[1]
	second := pilot.Partner{ID: "second", Kind: "service", TelegramID: 4}
	unselected := pilot.Partner{ID: "third", Kind: "service", TelegramID: 5}
	partners := []pilot.Partner{first, shop, second, unselected}
	enablePartnerList(t, db, partners)
	visits := car.Pilot(partners)
	today := pilot.Now()[:10]
	itemID := insertPlanItem(t, car, "Замена масла", &today, nil, nil)
	r, _, err := visits.Create(ctx, pilot.Draft{
		Kind: "maintenance", SourceID: itemID, Partners: []string{first.ID, shop.ID, second.ID, unselected.ID},
		Needs: []pilot.Need{{Name: "Масло", Quantity: 4000, Unit: "ml"}},
	}, "withdraw")
	if err != nil {
		t.Fatal(err)
	}
	board := func() pilot.Request {
		t.Helper()
		items, err := visits.Requests(ctx)
		if err != nil || len(items) != 1 {
			t.Fatalf("board: %+v %v", items, err)
		}
		return items[0]
	}
	tomorrow := domain.AddCalendarDays(today, 1)
	if err = db.PartnerDecline(ctx, pilot.Partner{ID: "outsider"}, r.ID, 1); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign withdrawal: %v", err)
	}
	if err = db.PartnerOffer(ctx, second, r.ID, pilot.Offer{Slot: tomorrow + "T12:00", Turnkey: 4200000}, 1); err != nil {
		t.Fatal(err)
	}
	stale := board().Options[0]
	for range 2 {
		if err = db.PartnerDecline(ctx, second, r.ID, 2); err != nil {
			t.Fatal(err)
		}
	}
	if list, err := db.PartnerRequests(ctx, second); err != nil || len(list) != 0 {
		t.Fatalf("withdrawn partner still has access: %v %v", list, err)
	}
	if err = db.PartnerOffer(ctx, second, r.ID, pilot.Offer{Slot: tomorrow + "T13:00", Turnkey: 4300000}, 3); !errors.Is(err, ErrNotFound) {
		t.Fatalf("new bid after withdrawal: %v", err)
	}
	if _, err = visits.Action(ctx, r.ID, "book", stale, pilot.Confirm{}); !errors.Is(err, pilot.ErrConflict) {
		t.Fatalf("withdrawn option: %v", err)
	}
	if got := board(); got.State != "open" || len(got.Options) > 0 || !slices.Equal(got.Declined, []string{second.ID}) {
		t.Fatalf("wrong open withdrawal: %+v", got)
	}
	if err = db.PartnerOffer(ctx, first, r.ID, pilot.Offer{Slot: tomorrow + "T11:00", Labor: 800000}, 1); err != nil {
		t.Fatal(err)
	}
	parts := pilot.Offer{Slot: tomorrow + "T10:00", Parts: []pilot.Part{{Index: 0, Compatible: true, SKU: "A", Price: 900000}}}
	if err = db.PartnerOffer(ctx, shop, r.ID, parts, 1); err != nil {
		t.Fatal(err)
	}
	if _, err = visits.Action(ctx, r.ID, "book", board().Options[0], pilot.Confirm{}); err != nil {
		t.Fatal(err)
	}
	if err = db.PartnerDecline(ctx, unselected, r.ID, 2); !errors.Is(err, pilot.ErrConflict) {
		t.Fatalf("unselected partner cancelled: %v", err)
	}
	change := pilot.Revision{Amount: 830000, Details: "Масло и фильтр"}
	for _, p := range []pilot.Partner{unselected, shop} {
		if err = db.PartnerRevise(ctx, p, r.ID, change, 2); !errors.Is(err, pilot.ErrConflict) {
			t.Fatalf("wrong partner revised: %v", err)
		}
	}
	for range 2 {
		if err = db.PartnerRevise(ctx, first, r.ID, change, 2); err != nil {
			t.Fatal(err)
		}
	}
	if err = db.PartnerRevise(ctx, first, r.ID, change, 3); !errors.Is(err, pilot.ErrConflict) {
		t.Fatalf("replaced pending revision: %v", err)
	}
	if err = db.PartnerReport(ctx, first, r.ID, pilot.Report{}, 4); !errors.Is(err, pilot.ErrConflict) {
		t.Fatalf("reported pending revision: %v", err)
	}
	if list, err := db.PartnerRequests(ctx, shop); err != nil || len(list) != 1 || list[0].Revision != nil || len(list[0].Declined) != 0 {
		t.Fatalf("shop access: %+v %v", list, err)
	}
	if list, err := db.PartnerRequests(ctx, first); err != nil || len(list) != 1 || list[0].Revision == nil || list[0].Revision.ID != 2 {
		t.Fatalf("service access: %+v %v", list, err)
	}
	for range 2 {
		if err = db.PartnerDecline(ctx, shop, r.ID, 2); err != nil {
			t.Fatal(err)
		}
	}
	if got := board(); got.State != "cancelled" || got.Revision != nil || !slices.Contains(got.Declined, shop.ID) {
		t.Fatalf("failed to cancel: %+v", got)
	}
	if n := migrationValue[int](t, db, "SELECT (SELECT count(*) FROM pilot_slots) + (SELECT count(*) FROM service_logs) + (SELECT count(*) FROM expenses)"); n != 0 {
		t.Fatalf("unfinished cancellation: %d", n)
	}
	for _, event := range []string{"declined", "revision", "partner_cancelled"} {
		if n := migrationValue[int](t, db, "SELECT count(*) FROM pilot_notifications WHERE event=?", event); n != 1 {
			t.Fatalf("expected one notice for %q, got %d", event, n)
		}
	}
}
