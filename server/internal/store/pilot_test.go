package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/pilot"
)

var testPartners = []pilot.Partner{
	{ID: "shop", Kind: "service", TelegramID: 1}, {ID: "parts", Kind: "shop", TelegramID: 2}, {ID: "studio", Kind: "care", TelegramID: 3},
}

func enablePartners(t *testing.T, db *Store) {
	t.Helper()
	enablePartnerList(t, db, testPartners)
}

func enablePartnerList(t *testing.T, db *Store, partners []pilot.Partner) {
	t.Helper()
	if err := db.BindPartners(t.Context(), partners, 10); err != nil {
		t.Fatal(err)
	}
	for _, p := range partners {
		if _, err := db.SetPartnerAvailability(t.Context(), p, 1, true); err != nil {
			t.Fatal(err)
		}
	}
}
func seedPilotOffer(t *testing.T, s *CarStore, id int64, o pilot.Offer) int64 {
	t.Helper()
	raw, err := json.Marshal(o)
	if err != nil {
		t.Fatal(err)
	}
	var offerID int64
	err = s.DB.QueryRowContext(t.Context(), "INSERT INTO pilot_offers(request_id,partner_id,payload) VALUES(?,?,?) RETURNING id", id, o.Partner.ID, string(raw)).Scan(&offerID)
	if err != nil {
		t.Fatal(err)
	}
	return offerID
}

func seedPilotReport(t *testing.T, s *CarStore, id int64, report pilot.Report) {
	t.Helper()
	raw, err := json.Marshal(report)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.DB.ExecContext(t.Context(), "UPDATE pilot_requests SET report=?,state='reported' WHERE id=? AND state='booked'", string(raw), id); err != nil {
		t.Fatal(err)
	}
}

func testPilotChoice(t *testing.T, s *CarStore, id int64) pilot.Option {
	t.Helper()
	items, err := s.Pilot(testPartners).Requests(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range items {
		if r.ID == id && len(r.Options) > 0 {
			return r.Options[0]
		}
	}
	t.Fatalf("no options for %d: %+v", id, items)
	return pilot.Option{}
}

func TestPilotConfirmOnce(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	enablePartners(t, db)
	car := provisionTestCar(t, db, 11)
	other := provisionTestCar(t, db, 22)
	today := pilot.Now()[:10]
	itemID := insertPlanItem(t, car, "Замена масла", &today, nil, nil)
	stock, _, err := car.CreateSupply(ctx, domain.CreateSupplyInput{Name: "Масло", Location: domain.SupplyGarage, Unit: domain.SupplyMilliliters, Quantity: 1000, PurchaseDate: domain.Today()}, "buy")
	if err != nil {
		t.Fatal(err)
	}
	draft := pilot.Draft{Kind: "maintenance", SourceID: itemID, Partners: []string{"parts", "shop"}, Needs: []pilot.Need{{Name: "Масло", Unit: "ml", Quantity: 5000, SupplyID: stock.ID, FromStock: 1000}}}
	if _, _, err = other.Pilot(testPartners).Create(ctx, draft, "new"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign item: %v", err)
	}
	r, created, err := car.Pilot(testPartners).Create(ctx, draft, "new")
	if err != nil || !created {
		t.Fatalf("create: %v", err)
	}
	if replay, created, err := car.Pilot(testPartners).Create(ctx, draft, "new"); err != nil || created || replay.ID != r.ID {
		t.Fatalf("replay: %+v, %v", replay, err)
	}
	if _, _, err := car.Pilot(testPartners).Create(ctx, draft, "again"); !errors.Is(err, pilot.ErrConflict) {
		t.Fatalf("second open request: %v", err)
	}
	if _, err := other.Pilot(testPartners).Action(ctx, r.ID, "cancel", pilot.Option{}, pilot.Confirm{}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign cancel: %v", err)
	}
	slot := domain.AddCalendarDays(today, 1) + "T12:00"
	seedPilotOffer(t, car, r.ID, pilot.Offer{Partner: pilot.Partner{ID: "parts", Kind: "shop"}, Delivery: 20000, Slot: slot, Parts: []pilot.Part{{Index: 0, Compatible: true, Price: 410001, SKU: "oil"}}})
	seedPilotOffer(t, car, r.ID, pilot.Offer{Partner: pilot.Partner{ID: "shop", Kind: "service"}, Labor: 150000, Slot: slot})
	choice := testPilotChoice(t, car, r.ID)
	if replay, created, err := car.Pilot(testPartners).Create(ctx, draft, "new"); err != nil || created || len(replay.Options) != 1 || !samePilotOption(replay.Options[0], choice) {
		t.Fatalf("replay after offers: %+v, %v", replay, err)
	}
	withoutShop := car.Pilot(testPartners[:1])
	if _, err = withoutShop.Action(ctx, r.ID, "book", choice, pilot.Confirm{}); !errors.Is(err, pilot.ErrConflict) {
		t.Fatal("inactive shop was booked")
	}
	forged := choice
	forged.Total--
	if _, err = car.Pilot(testPartners).Action(ctx, r.ID, "book", forged, pilot.Confirm{}); !errors.Is(err, pilot.ErrConflict) {
		t.Fatalf("tampered price: %v", err)
	}
	if _, err = car.Pilot(testPartners).Action(ctx, r.ID, "book", choice, pilot.Confirm{}); err != nil {
		t.Fatal(err)
	}
	report := pilot.Report{Date: today, Amount: 155000, WarrantyMonths: 6, Details: "Заменено масло"}
	seedPilotReport(t, car, r.ID, report)
	confirm := pilot.Confirm{Report: report, Supplies: []domain.SupplyUse{{SupplyID: stock.ID, Quantity: 900}}}
	confirm.Report.Amount++
	if _, err = car.Pilot(testPartners).Action(ctx, r.ID, "confirm", pilot.Option{}, confirm); !errors.Is(err, pilot.ErrConflict) {
		t.Fatalf("report mismatch: %v", err)
	}
	if _, err = car.Pilot(testPartners).Action(ctx, r.ID, "reject", pilot.Option{}, confirm); !errors.Is(err, pilot.ErrConflict) {
		t.Fatalf("rejected a different report: %v", err)
	}
	confirm.Report = report
	if _, err = car.Pilot(testPartners).Action(ctx, r.ID, "reject", pilot.Option{}, confirm); err != nil {
		t.Fatal(err)
	}
	if _, err = car.Pilot(testPartners).Action(ctx, r.ID, "confirm", pilot.Option{}, confirm); !errors.Is(err, pilot.ErrConflict) {
		t.Fatalf("rejected report: %v", err)
	}
	seedPilotReport(t, car, r.ID, report)
	if _, err = car.Pilot(testPartners).Action(ctx, r.ID, "confirm", pilot.Option{}, confirm); !errors.Is(err, pilot.ErrConflict) {
		t.Fatalf("changed price without explicit consent: %v", err)
	}
	confirm.AcceptChanges = true
	migrationExec(t, db, `CREATE TRIGGER simulate_failure BEFORE INSERT ON warranties BEGIN SELECT RAISE(ABORT, 'failure'); END;`)
	if _, err = car.Pilot(testPartners).Action(ctx, r.ID, "confirm", pilot.Option{}, confirm); err == nil {
		t.Fatal("expected rollback")
	}
	if n := migrationValue[int](t, db, "SELECT (SELECT count(*) FROM expenses)+(SELECT count(*) FROM supply_uses)+(SELECT count(*) FROM service_logs)"); n != 0 {
		t.Fatalf("partial confirmation: %d rows", n)
	}
	migrationExec(t, db, "DROP TRIGGER simulate_failure")
	var logID int64
	for range 2 {
		saved, err := car.Pilot(testPartners).Action(ctx, r.ID, "confirm", pilot.Option{}, confirm)
		if err != nil || saved.LogID == 0 || logID != 0 && saved.LogID != logID {
			t.Fatalf("confirmation: %+v %v", saved, err)
		}
		logID = saved.LogID
	}
	logs, err := car.ServiceLogs(ctx)
	if err != nil || len(logs) != 1 || logs[0].ID != logID || *logs[0].Amount != 585001 || logs[0].ExpenseID == nil {
		t.Fatalf("history: %+v %v", logs, err)
	}
	warranties, err := car.Warranties(ctx, today)
	if err != nil || len(warranties) != 1 || *warranties[0].ServiceLogID != logID || warranties[0].Months != 6 {
		t.Fatalf("warranties: %+v %v", warranties, err)
	}
	balances, err := car.Supplies(ctx)
	if err != nil || len(balances) != 1 || balances[0].Quantity != 100 {
		t.Fatalf("stock: %+v %v", balances, err)
	}
	if n := migrationValue[int](t, db, "SELECT count(*) FROM expenses WHERE amount_kopecks=585001"); n != 1 {
		t.Fatalf("expenses = %d", n)
	}
	if day := migrationValue[string](t, db, "SELECT last_done_date FROM maintenance_items WHERE id=?", itemID); day != today {
		t.Fatalf("last done %q", day)
	}
}

func TestPilotSlotAndPass(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	enablePartners(t, db)
	first := provisionTestCar(t, db, 11)
	other := provisionTestCar(t, db, 22)
	today := pilot.Now()[:10]
	draft := pilot.Draft{Kind: "wash", Class: "SUV", Partners: []string{"studio"}}
	offer := pilot.Offer{Partner: pilot.Partner{ID: "studio", Kind: "care"}, Turnkey: 490000, Visits: 4, Slot: domain.AddCalendarDays(today, 1) + "T11:00"}
	var ids [2]int64
	var opts [2]pilot.Option
	cars := []*CarStore{first, other}
	for i, car := range cars {
		r, created, err := car.Pilot(testPartners).Create(ctx, draft, "wash")
		if err != nil || !created {
			t.Fatal(err)
		}
		ids[i] = r.ID
		seedPilotOffer(t, car, r.ID, offer)
		opts[i] = testPilotChoice(t, car, r.ID)
	}
	results := make(chan error, 2)
	for i, car := range cars {
		go func() {
			_, err := car.Pilot(testPartners).Action(ctx, ids[i], "book", opts[i], pilot.Confirm{})
			results <- err
		}()
	}
	x, y := <-results, <-results
	if !(x == nil && errors.Is(y, pilot.ErrConflict) || y == nil && errors.Is(x, pilot.ErrConflict)) {
		t.Fatalf("concurrent bookings: %v / %v", x, y)
	}
	for i, car := range cars {
		if _, err := car.Pilot(testPartners).Action(ctx, ids[i], "cancel", pilot.Option{}, pilot.Confirm{}); err != nil {
			t.Fatal(err)
		}
	}
	r, _, err := first.Pilot(testPartners).Create(ctx, draft, "pass")
	if err != nil {
		t.Fatal(err)
	}
	seedPilotOffer(t, first, r.ID, offer)
	if _, err = first.Pilot(testPartners).Action(ctx, r.ID, "book", testPilotChoice(t, first, r.ID), pilot.Confirm{}); err != nil {
		t.Fatal(err)
	}
	report := pilot.Report{Date: today, Amount: 490000}
	seedPilotReport(t, first, r.ID, report)
	if _, err = first.Pilot(testPartners).Action(ctx, r.ID, "confirm", pilot.Option{}, pilot.Confirm{Report: report}); err != nil {
		t.Fatal(err)
	}
	draft.PassID = r.ID
	if _, _, err = other.Pilot(testPartners).Create(ctx, draft, "foreign"); !errors.Is(err, pilot.ErrConflict) {
		t.Fatalf("foreign pass: %v", err)
	}
	offer.Turnkey, offer.Visits = 0, 1
	for i := range 3 {
		use, _, err := first.Pilot(testPartners).Create(ctx, draft, fmt.Sprint(i))
		if err != nil {
			t.Fatal(err)
		}
		offer.Slot = domain.AddCalendarMonths(today, 1) + "T12:00"
		seedPilotOffer(t, first, use.ID, offer)
		offer.Slot = domain.AddCalendarDays(today, 1) + "T1" + fmt.Sprint(i+2) + ":00"
		validID := seedPilotOffer(t, first, use.ID, offer)
		choice := testPilotChoice(t, first, use.ID)
		if choice.OfferID != validID || choice.Mode != "pass" || choice.Total != 0 {
			t.Fatalf("pass option: %+v", choice)
		}
		if _, err = first.Pilot(testPartners).Action(ctx, use.ID, "book", choice, pilot.Confirm{}); err != nil {
			t.Fatal(err)
		}
		free := pilot.Report{Date: today}
		seedPilotReport(t, first, use.ID, free)
		if _, err = first.Pilot(testPartners).Action(ctx, use.ID, "confirm", pilot.Option{}, pilot.Confirm{Report: free}); err != nil {
			t.Fatal(err)
		}
	}
	if _, _, err = first.Pilot(testPartners).Create(ctx, draft, "overdraft"); !errors.Is(err, pilot.ErrConflict) {
		t.Fatalf("fifth wash: %v", err)
	}
	if n := migrationValue[int](t, db, "SELECT count(*) FROM expenses WHERE category='wash'"); n != 1 {
		t.Fatalf("charged %d times", n)
	}
	if err := db.ArchiveCar(ctx, first.scope.UserID, first.scope.CarID); err != nil {
		t.Fatal(err)
	}
	if _, err := first.Pilot(testPartners).Requests(ctx); !errors.Is(err, ErrNotFound) {
		t.Fatalf("archived car: %v", err)
	}
	if _, err := db.DeleteCar(ctx, first.scope.UserID, first.scope.CarID); err != nil {
		t.Fatal(err)
	}
	if n := migrationValue[int](t, db, "SELECT count(*) FROM pilot_requests"); n != 1 {
		t.Fatalf("expected only the other account's request, got %d", n)
	}
	assertMigrationForeignKeys(t, db)
}

func TestPilotResolveIssue(t *testing.T) {
	t.Parallel()
	for _, stale := range []bool{false, true} {
		t.Run(fmt.Sprintf("changed_linked_work=%t", stale), func(t *testing.T) {
			ctx := t.Context()
			car := openMigratedStore(t)
			enablePartners(t, &Store{DB: car.DB})
			today := pilot.Now()[:10]
			itemID := insertPlanItem(t, car, "Проверка ходовой", &today, nil, nil)
			issue, err := car.CreateIssue(ctx, domain.CarIssue{Title: "Стук", Severity: domain.SeverityMedium, ReportedDate: today, MaintenanceItemID: &itemID})
			if err != nil {
				t.Fatal(err)
			}
			r, _, err := car.Pilot(testPartners).Create(ctx, pilot.Draft{Kind: "issue", SourceID: issue.ID, Partners: []string{"shop"}}, "issue")
			if err != nil {
				t.Fatal(err)
			}
			seedPilotOffer(t, car, r.ID, pilot.Offer{Partner: pilot.Partner{ID: "shop", Kind: "service"}, Turnkey: 780000, Slot: domain.AddCalendarDays(today, 1) + "T14:00"})
			if _, err = car.Pilot(testPartners).Action(ctx, r.ID, "book", testPilotChoice(t, car, r.ID), pilot.Confirm{}); err != nil {
				t.Fatal(err)
			}
			report := pilot.Report{Date: today, Amount: 780000, Details: "Стойки заменены"}
			seedPilotReport(t, car, r.ID, report)
			if stale {
				if _, err = car.UpdateMaintenance(ctx, itemID, today, func(m *domain.MaintenanceItem) { m.Title = "Другая работа" }); err != nil {
					t.Fatal(err)
				}
			}
			if _, err = car.Pilot(testPartners).Action(ctx, r.ID, "confirm", pilot.Option{}, pilot.Confirm{Report: report}); !errors.Is(err, pilot.ErrConflict) {
				t.Fatalf("changed work at same price without consent: %v", err)
			}
			saved, err := car.Pilot(testPartners).Action(ctx, r.ID, "confirm", pilot.Option{}, pilot.Confirm{Report: report, AcceptChanges: true})
			if stale {
				if !errors.Is(err, pilot.ErrConflict) {
					t.Fatalf("changed work: %v", err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			issues, err := car.Issues(ctx, "resolved")
			if err != nil || len(issues) != 1 || issues[0].ResolvedLogID == nil || *issues[0].ResolvedLogID != saved.LogID {
				t.Fatalf("issue: %+v %v", issues, err)
			}
		})
	}
}

func TestPartnerAvailabilityLifecycle(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	ctx := t.Context()
	partners := testPartners[:1]
	svc := partners[0]
	bind := func(list []pilot.Partner, botID int64) {
		t.Helper()
		if err := db.BindPartners(ctx, list, botID); err != nil {
			t.Fatal(err)
		}
	}
	assert := func(ready bool) {
		t.Helper()
		list, err := db.AvailablePartners(ctx, partners)
		if err != nil || (len(list) == 1) != ready {
			t.Fatalf("expected ready=%v, got %v %v", ready, list, err)
		}
	}
	set := func(id int, active, want bool) {
		t.Helper()
		got, err := db.SetPartnerAvailability(ctx, svc, id, active)
		if err != nil || got != want {
			t.Fatalf("message %d changed readiness to %v: %v", id, got, err)
		}
		assert(want)
	}
	bind(partners, 20)
	assert(false)
	foreign := svc
	foreign.TelegramID++
	if _, err := db.SetPartnerAvailability(ctx, foreign, 1, true); err == nil {
		t.Fatal("unbound recipient accepted")
	}
	set(2, true, true)
	bind(partners, 20)
	assert(true)
	set(4, false, false)
	set(2, true, false)
	set(5, true, true)
	bind(nil, 20)
	bind(partners, 20)
	assert(false)
	set(5, true, false)
	set(6, true, true)
	bind(partners, 21)
	assert(false)
	set(1, true, true)
}

// Separate connection pools exercise SQLite's slot constraint rather than
// relying on the single connection of the normal server.
func TestPilotConcurrentServiceBooking(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	enablePartners(t, db)
	path := migrationValue[string](t, db, "SELECT file FROM pragma_database_list WHERE name='main'")
	second, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer second.DB.Close()
	service := testPartners[0]
	today := pilot.Now()[:10]
	o := pilot.Offer{Slot: domain.AddCalendarDays(today, 1) + "T10:00", Turnkey: 4000000}
	var visits [2]PilotStore
	var ids [2]int64
	var choices [2]pilot.Option
	for i, repo := range []*Store{db, second} {
		car := provisionTestCar(t, repo, int64(900+i))
		item := insertPlanItem(t, car, "Замена масла", &today, nil, nil)
		visits[i] = car.Pilot(testPartners)
		job, _, err := visits[i].Create(ctx, pilot.Draft{Kind: "maintenance", SourceID: item, Partners: []string{service.ID}}, "visit")
		if err != nil {
			t.Fatal(err)
		}
		ids[i] = job.ID
		if err := repo.PartnerOffer(ctx, service, job.ID, o, int64(i+1)); err != nil {
			t.Fatal(err)
		}
		choices[i] = testPilotChoice(t, car, job.ID)
	}
	start := make(chan struct{})
	type outcome struct {
		index int
		err   error
	}
	results := make(chan outcome, len(ids))
	for i := range ids {
		go func() {
			<-start
			_, err := visits[i].Action(ctx, ids[i], "book", choices[i], pilot.Confirm{})
			results <- outcome{i, err}
		}()
	}
	close(start)
	win, lose := <-results, <-results
	if win.err != nil {
		win, lose = lose, win
	}
	if win.err != nil || !errors.Is(lose.err, pilot.ErrConflict) {
		t.Fatalf("concurrent bookings: %v / %v", win.err, lose.err)
	}
	if n := migrationValue[int](t, db, "SELECT COUNT(*) FROM pilot_slots"); n != 1 {
		t.Fatalf("slot count: %d", n)
	}
	requests, err := visits[lose.index].Requests(ctx)
	if err != nil || len(requests) != 1 || requests[0].State != "open" || len(requests[0].Options) != 0 || requests[0].Offers[0].Unavailable != "busy" {
		t.Fatalf("losing request: %+v, %v", requests, err)
	}
	if _, err := visits[win.index].Action(ctx, ids[win.index], "cancel", pilot.Option{}, pilot.Confirm{}); err != nil {
		t.Fatal(err)
	}
	if _, err := visits[lose.index].Action(ctx, ids[lose.index], "book", choices[lose.index], pilot.Confirm{}); err != nil {
		t.Fatalf("slot was not released: %v", err)
	}
}

func TestPilotStockUsedBetweenOfferAndBooking(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	enablePartners(t, db)
	car := provisionTestCar(t, db, 11)
	today := pilot.Now()[:10]
	stock, _, err := car.CreateSupply(ctx, domain.CreateSupplyInput{
		Name: "Фильтр", Location: domain.SupplyGarage, Unit: domain.SupplyPieces, Quantity: 1, PurchaseDate: domain.Today(),
	}, "filter")
	if err != nil {
		t.Fatal(err)
	}
	draft := pilot.Draft{
		Kind: "maintenance", SourceID: insertPlanItem(t, car, "Замена фильтра", &today, nil, nil),
		Partners: []string{testPartners[0].ID},
		Needs:    []pilot.Need{{Name: stock.Name, Quantity: 1, Unit: "pcs", FromStock: 1, SupplyID: stock.ID}},
	}
	repo := car.Pilot(testPartners)
	r, _, err := repo.Create(ctx, draft, "visit")
	if err != nil {
		t.Fatal(err)
	}
	seedPilotOffer(t, car, r.ID, pilot.Offer{
		Partner: testPartners[0], Slot: domain.AddCalendarDays(today, 1) + "T12:00", Labor: 800_000, Turnkey: 4_000_000,
	})
	stale := testPilotChoice(t, car, r.ID)
	if stale.Mode != "basket" {
		t.Fatalf("missing basket: %+v", stale)
	}
	if _, _, err := car.CreateServiceLog(ctx, domain.CreateServiceLogInput{
		Kind: domain.LogService, Title: "Другой визит", WorkInput: domain.WorkInput{
			DoneDate: domain.Today(), Supplies: []domain.SupplyUse{{SupplyID: stock.ID, Quantity: 1}},
		},
	}, "other"); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.Action(ctx, r.ID, "book", stale, pilot.Confirm{}); !errors.Is(err, pilot.ErrConflict) {
		t.Fatalf("stale stock: %v", err)
	}
	board, err := repo.Requests(ctx)
	if err != nil || len(board) != 1 || !board[0].StockUnavailable || len(board[0].Options) != 1 || board[0].Options[0].Mode != "turnkey" {
		t.Fatalf("show only available package: %+v %v", board, err)
	}
	if _, err := repo.Action(ctx, r.ID, "book", board[0].Options[0], pilot.Confirm{}); err != nil {
		t.Fatal(err)
	}
}
