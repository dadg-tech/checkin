package store

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func historySeller(t *testing.T) (*Store, domain.CarScope) {
	t.Helper()
	db := openStoreForCarTest(t)
	user, err := db.EnsureDevGuest(t.Context(), 101, "Продавец")
	if err != nil {
		t.Fatal(err)
	}
	scope := migrationActiveCar(t, db, user.ID)
	migrationExec(t, db, `
		UPDATE cars SET name='BMW X3 А123ВС77', spec='G01', plate='А123ВС77', vin='1HGCM82650A000000',
			photo_path='private.jpg', onboarding_state=NULL WHERE id = ?`, scope.CarID)
	return db, scope
}

func offerHistory(t *testing.T, db *Store, seller domain.CarScope) string {
	t.Helper()
	token, err := db.CreateHistoryTransfer(t.Context(), seller.UserID, seller.CarID)
	if err != nil || len(token) != 43 {
		t.Fatalf("create transfer: %q %v", token, err)
	}
	return token
}

func TestHistoryTransferSeparationAndGuestAccess(t *testing.T) {
	t.Parallel()
	db, seller := historySeller(t)
	ctx := t.Context()
	migrationExec(t, db, `
		INSERT INTO expenses (id,car_id,entry_date,category,amount_kopecks,comment,created_at,updated_at) VALUES
			(10,1,'2024-04-10','service',120000,'private','2024-05-01','2024-05-01'),
			(11,1,'2024-02-01','wash',50000,'private','2024-02-01','2024-02-01');
		INSERT INTO maintenance_items (id,car_id,kind,title,notes,interval_km,remind_days_before,remind_km_before,created_at,updated_at,expected_amount_kopecks,created_by_user_id) VALUES
			(21,1,'service','ТО','private',12000,5,300,'2024-05-01','2024-05-01',100000,1),
			(22,1,'document','ОСАГО','private',NULL,5,300,'2024-05-01','2024-05-01',100000,1);
	`)
	migrationExec(t, db, `
		INSERT INTO service_logs (id,car_id,kind,title,done_date,amount_kopecks,comment,maintenance_item_id,expense_id,idempotency_key,idempotency_response,created_at,updated_at,created_by_user_id) VALUES
			(31,1,'service','Замена масла 1HGCM82650A000000','2024-04-10',120000,'private',21,10,'k',?,'2024-05-01','2024-05-01',1),
			(32,1,'repair','Ремонт','2024-06-12',NULL,'private',NULL,NULL,NULL,NULL,'2024-06-12','2024-06-12',1),
			(33,1,'document','ОСАГО','2024-01-01',NULL,'private',22,NULL,NULL,NULL,'2024-01-01','2024-01-01',1),
			(34,1,'service','Мойка','2024-02-01',NULL,'private',NULL,11,NULL,NULL,'2024-02-01','2024-02-01',1);
	`, []byte{0xab})
	migrationExec(t, db, `
		INSERT INTO attachments (car_id,service_log_id,file_path,original_name,content_type,size_bytes,created_at)
			VALUES (1,31,'file.pdf','private.pdf','application/pdf',100,'2024-05-01');
		INSERT INTO installed_parts (car_id,id,service_log_id,zone,name,name_key,sku,amount_kopecks,purchase_url)
			VALUES (1,'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',31,'engine','Фильтр','фильтр','OF-7',90000,'https://example.org/private'),
			       (1,'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',31,'engine','Свеча 100 ₽','свеча 100 ₽','S-1',NULL,''),
			       (1,'cccccccc-cccc-cccc-cccc-cccccccccccc',31,'engine','Свеча 200 ₽','свеча 200 ₽','S-2',NULL,'');
		INSERT INTO odometer_readings (car_id,odometer_km,recorded_date,source,expense_id,service_log_id,created_at,created_by_user_id) VALUES
			(1,20000,'2024-02-01','expense',11,NULL,'2024-02-01',1),
			(1,21000,'2024-04-10','expense',10,NULL,'2024-05-01',1),
			(1,22500,'2024-06-12','service',NULL,32,'2024-06-12',1),
			(1,24000,'2024-07-06','manual',NULL,NULL,'2024-07-20',1);
		UPDATE tire_sets SET model='Hakkapeliitta', storage_location='private' WHERE season='winter';
		INSERT INTO tire_changeovers (car_id,season,date,odometer_km) VALUES (1,'winter','2024-11-12',25000);`)
	for _, side := range []string{"left", "right"} {
		if err := db.ForCar(seller).SavePart(ctx, newRecordUUID(), PartInput{
			ServiceLogID: 32, Zone: "front", Name: "Рычаг", Side: side, Axle: "front",
			SKU: "00-A", Manufacturer: "Марка 1HGCM82650A000000",
		}); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.ForCar(seller).SavePartCandidate(ctx, newRecordUUID(), PartCandidateInput{
		Zone: "brakes", Name: "Датчик", SKU: "private",
	}); err != nil {
		t.Fatal(err)
	}
	public, err := db.ForCar(seller).ShareDossier(ctx)
	if err != nil {
		t.Fatal(err)
	}
	token := offerHistory(t, db, seller)
	name, err := db.HistoryTransferName(ctx, token)
	if err != nil || !strings.Contains(name, "BMW X3") || strings.Contains(name, "123") {
		t.Fatalf("preview: %s %v", name, err)
	}
	buyerID, car, err := db.AcceptGuestHistoryTransfer(ctx, 202, "Покупатель", token)
	if err != nil || buyerID == seller.UserID || car.ID == seller.CarID || car.Name != name || !car.WritesAllowed || car.AccessRole != domain.RoleOwner {
		t.Fatalf("accepted: %d %+v %v", buyerID, car, err)
	}
	user, err := db.User(ctx, buyerID)
	if err != nil || user.ActiveCarCount != 1 || user.CarLimit != 1 || user.Access.Status != domain.AccessInvitedGuest {
		t.Fatalf("buyer: %+v %v", user, err)
	}
	if summary, err := db.AdminSummary(ctx); err != nil || summary.InvitedGuests != 2 || summary.RedeemedInvites != 0 {
		t.Fatalf("guest access must not spend invitation quota: %+v %v", summary, err)
	}
	if guestCars, err := db.Cars(ctx, buyerID); err != nil || len(guestCars) != 1 || guestCars[0].OnboardingPending {
		t.Fatalf("buyer cars: %+v %v", guestCars, err)
	}
	if _, err := db.AuthorizeCar(ctx, buyerID, seller.CarID, PermRead); !errors.Is(err, ErrNotFound) {
		t.Fatalf("seller's original accessible to buyer: %v", err)
	}
	if _, err := db.AuthorizeCar(ctx, seller.UserID, car.ID, PermRead); !errors.Is(err, ErrNotFound) {
		t.Fatalf("buyer copy accessible to seller: %v", err)
	}
	if _, err := db.Dossier(ctx, public, domain.Today()); !errors.Is(err, ErrNotFound) {
		t.Fatalf("public dossier retained: %v", err)
	}
	if active, _, err := db.HistoryTransferState(ctx, seller.UserID, seller.CarID); err != nil || active {
		t.Fatalf("transfer still active: %v %v", active, err)
	}
	if _, err := db.AcceptHistoryTransfer(ctx, buyerID, token); !errors.Is(err, ErrNotFound) {
		t.Fatalf("replay: %v", err)
	}
	sold, err := db.User(ctx, seller.UserID)
	if err != nil || sold.ActiveCarCount != 0 {
		t.Fatalf("seller's slot not freed: %+v %v", sold, err)
	}
	if err := db.UnarchiveCar(ctx, seller.UserID, seller.CarID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.CreateHistoryTransfer(ctx, seller.UserID, seller.CarID); !errors.Is(err, ErrHistoryTransferred) {
		t.Fatalf("new offer after unarchive: %v", err)
	}
	for _, check := range []struct {
		query string
		count int
	}{
		{`SELECT COUNT(*) FROM cars WHERE id=? AND vin='' AND plate='' AND photo_path IS NULL AND spec='G01' AND odometer_km=24000`, 1},
		{`SELECT COUNT(*) FROM expenses WHERE car_id=?`, 0},
		{`SELECT COUNT(*) FROM attachments WHERE car_id=?`, 0},
		{`SELECT COUNT(*) FROM maintenance_items WHERE car_id=?`, 1},
		{`SELECT COUNT(*) FROM service_logs WHERE car_id=?`, 2},
		{`SELECT COUNT(*) FROM service_logs sl JOIN maintenance_items m ON m.car_id=sl.car_id AND sl.maintenance_item_id=m.id
			WHERE sl.car_id=? AND sl.id<>31 AND m.id<>21 AND m.interval_km=12000 AND m.notes='' AND m.expected_amount_kopecks IS NULL
			AND sl.amount_kopecks IS NULL AND sl.comment='' AND sl.expense_id IS NULL AND sl.title NOT LIKE '%1HGCM%'
			AND sl.idempotency_key IS NULL AND sl.idempotency_response IS NULL AND sl.created_at='2024-05-01'
			AND m.created_by_user_id IS NULL AND sl.created_by_user_id IS NULL`, 1},
		{`SELECT COUNT(*) FROM installed_parts p JOIN service_logs sl ON p.car_id=sl.car_id AND sl.id=p.service_log_id
			WHERE p.car_id=? AND p.id<>'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' AND p.zone='engine' AND p.name='Фильтр'
			AND p.sku='OF-7' AND p.amount_kopecks IS NULL AND p.purchase_url='' AND sl.kind='service'`, 1},
		{`SELECT COUNT(*) FROM installed_parts WHERE car_id=? AND name LIKE 'Свеча%' AND name NOT LIKE '%₽%' AND sku IN ('S-1','S-2')`, 2},
		{`SELECT COUNT(DISTINCT side) FROM installed_parts WHERE car_id=? AND name='Рычаг' AND axle='front' AND manufacturer='Марка …' AND sku='00-A'`, 2},
		{`SELECT COUNT(*) FROM part_candidates WHERE car_id=?`, 0},
		{`SELECT COUNT(*) FROM odometer_readings WHERE car_id=? AND expense_id IS NULL AND created_by_user_id IS NULL`, 4},
		{`SELECT COUNT(*) FROM odometer_readings WHERE car_id=? AND source='service' AND service_log_id IS NOT NULL`, 2},
		{`SELECT COUNT(*) FROM odometer_readings WHERE car_id=? AND odometer_km=21000 AND created_at='2024-05-01'`, 1},
		{`SELECT COUNT(*) FROM tire_sets WHERE car_id=? AND model='Hakkapeliitta' AND storage_location=''`, 1},
		{`SELECT COUNT(*) FROM tire_changeovers WHERE car_id=? AND season='winter' AND odometer_km=25000`, 1},
	} {
		if got := migrationValue[int](t, db, check.query, car.ID); got != check.count {
			t.Errorf("%s: got %d want %d", check.query, got, check.count)
		}
	}
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM service_logs WHERE car_id=? AND comment='private'", seller.CarID); count != 4 {
		t.Fatal("seller history changed")
	}
	assertMigrationForeignKeys(t, db)
}

func TestHistoryTransferLifecycle(t *testing.T) {
	t.Parallel()
	db, seller := historySeller(t)
	ctx := t.Context()
	if _, err := db.CreateHistoryTransfer(ctx, seller.UserID, seller.CarID); !errors.Is(err, ErrHistoryEmpty) {
		t.Fatalf("empty transfer: %v", err)
	}
	if _, _, err := db.ForCar(seller).CreateReading(ctx, 14000, "2024-04-10"); err != nil {
		t.Fatal(err)
	}
	buyer, err := db.EnsureUserWithDefaultCar(ctx, 202, "Покупатель")
	if err != nil {
		t.Fatal(err)
	}
	pending := migrationActiveCar(t, db, buyer.ID)
	editor := WithActor(ctx, buyer.ID)
	if _, err := db.CreateHistoryTransfer(editor, seller.UserID, seller.CarID); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("editor created transfer: %v", err)
	}
	prev := offerHistory(t, db, seller)
	token := offerHistory(t, db, seller)
	if _, err := db.HistoryTransferName(ctx, prev); !errors.Is(err, ErrNotFound) {
		t.Fatalf("old token valid: %v", err)
	}
	if err := db.RevokeHistoryTransfer(editor, seller.UserID, seller.CarID); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("editor revoked transfer: %v", err)
	}
	if _, err := db.AcceptHistoryTransfer(ctx, seller.UserID, token); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("self transfer: %v", err)
	}
	if err := db.RevokeHistoryTransfer(ctx, seller.UserID, seller.CarID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.AcceptHistoryTransfer(ctx, buyer.ID, token); !errors.Is(err, ErrNotFound) {
		t.Fatalf("revoked token accepted: %v", err)
	}
	token = offerHistory(t, db, seller)
	migrationExec(t, db, `UPDATE history_transfers SET expires_at = ?`, time.Now().Unix()-1)
	if _, err := db.AcceptHistoryTransfer(ctx, buyer.ID, token); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expired token accepted: %v", err)
	}
	token = offerHistory(t, db, seller)
	if err := db.ArchiveCar(ctx, seller.UserID, seller.CarID); err != nil {
		t.Fatal(err)
	}
	if err := db.UnarchiveCar(ctx, seller.UserID, seller.CarID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.AcceptHistoryTransfer(ctx, buyer.ID, token); !errors.Is(err, ErrNotFound) {
		t.Fatalf("archived transfer revived: %v", err)
	}
	token = offerHistory(t, db, seller)
	migrationExec(t, db, `UPDATE tire_sets SET storage_location='private' WHERE car_id=? AND season='summer'`, pending.CarID)
	if _, err := db.AcceptHistoryTransfer(ctx, buyer.ID, token); !errors.Is(err, ErrCarLimit) {
		t.Fatalf("overwrote nonempty car: %v", err)
	}
	if active, _, err := db.HistoryTransferState(ctx, seller.UserID, seller.CarID); err != nil || !active {
		t.Fatalf("rolled-back transfer: %v %v", active, err)
	}
	if u, err := db.User(ctx, buyer.ID); err != nil || u.Access.AllowsWrite() {
		t.Fatalf("rolled-back guest grant: %+v %v", u, err)
	}
	migrationExec(t, db, `UPDATE tire_sets SET storage_location='' WHERE car_id=?`, pending.CarID)
	if _, _, err := db.ForCar(pending).SaveEstimate(WithActor(ctx, buyer.ID), SaveEstimateInput{Text: "Осмотр 1000"}, "estimate"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.AcceptHistoryTransfer(ctx, buyer.ID, token); !errors.Is(err, ErrCarLimit) {
		t.Fatalf("reused car with an estimate: %v", err)
	}
	migrationExec(t, db, `DELETE FROM agreed_estimates WHERE car_id=?`, pending.CarID)
	if _, _, err := db.ForCar(pending).CreateRetrofitProject(WithActor(ctx, buyer.ID), RetrofitProjectInput{
		Title: "Камера", Status: "planned", Items: []RetrofitItem{}, ExpenseIDs: []int64{},
	}, "camera"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.AcceptHistoryTransfer(ctx, buyer.ID, token); !errors.Is(err, ErrCarLimit) {
		t.Fatalf("reused car with a retrofit project: %v", err)
	}
	migrationExec(t, db, `DELETE FROM retrofit_projects WHERE car_id=?`, pending.CarID)
	id := newRecordUUID()
	if err := db.ForCar(pending).SavePartCandidate(ctx, id, PartCandidateInput{Zone: "engine", Name: "Фильтр", SKU: "ABC"}); err != nil {
		t.Fatal(err)
	}
	if _, err := db.AcceptHistoryTransfer(ctx, buyer.ID, token); !errors.Is(err, ErrCarLimit) {
		t.Fatalf("reused car with a parts plan: %v", err)
	}
	if err := db.ForCar(pending).DeletePartCandidate(ctx, id); err != nil {
		t.Fatal(err)
	}
	valuation, err := db.ForCar(pending).SaveValuation(ctx, domain.ValuationInput{
		ValuedOn: "2026-01-10", AmountKopecks: 2_000_000, Source: domain.ValuationManual,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.AcceptHistoryTransfer(ctx, buyer.ID, token); !errors.Is(err, ErrCarLimit) {
		t.Fatalf("reused car with a valuation: %v", err)
	}
	if err := db.ForCar(pending).DeleteValuation(ctx, valuation.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ForCar(pending).SaveFinancing(ctx, domain.FinancingInput{
		Kind: domain.FinancingLoan, PrincipalKopecks: 1_000_000, AnnualRateBps: 1200,
		TermMonths: 12, StartDate: "2026-01-01", ScheduleType: domain.ScheduleAnnuity,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := db.AcceptHistoryTransfer(ctx, buyer.ID, token); !errors.Is(err, ErrCarLimit) {
		t.Fatalf("reused car with financing: %v", err)
	}
	if err := db.ForCar(pending).DeleteFinancing(ctx); err != nil {
		t.Fatal(err)
	}
	car, err := db.AcceptHistoryTransfer(ctx, buyer.ID, token)
	if err != nil || car.ID != pending.CarID || car.OnboardingPending {
		t.Fatalf("empty pending car reuse: %+v %v", car, err)
	}
}

func TestHistoryTransferDoesNotReuseSharedPlaceholder(t *testing.T) {
	t.Parallel()
	db, seller := historySeller(t)
	ctx := t.Context()
	if _, _, err := db.ForCar(seller).CreateReading(ctx, 12000, "2024-01-10"); err != nil {
		t.Fatal(err)
	}
	token := offerHistory(t, db, seller)
	buyer, err := db.EnsureDevGuest(ctx, 202, "Покупатель")
	if err != nil {
		t.Fatal(err)
	}
	pending := migrationActiveCar(t, db, buyer.ID)
	invite, _, err := db.CreateFamilyInvite(ctx, buyer.ID, pending.CarID, "family:buyer")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.AcceptHistoryTransfer(ctx, buyer.ID, token); !errors.Is(err, ErrCarLimit) {
		t.Fatalf("reused car with a pending family invite: %v", err)
	}
	editor, err := db.AdmitGarageMember(ctx, 303, "Редактор", invite.code)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.AcceptHistoryTransfer(ctx, buyer.ID, token); !errors.Is(err, ErrCarLimit) {
		t.Fatalf("reused car with an active family editor: %v", err)
	}
	if err := db.RemoveFamilyMember(ctx, buyer.ID, editor.ID, pending.CarID); err != nil {
		t.Fatal(err)
	}
	car, err := db.AcceptHistoryTransfer(ctx, buyer.ID, token)
	if err != nil || car.ID != pending.CarID {
		t.Fatalf("reuse after revocation: %+v %v", car, err)
	}
	if _, err := db.AuthorizeCar(ctx, editor.ID, car.ID, PermRead); !errors.Is(err, ErrNotFound) {
		t.Fatalf("former editor sees transferred history: %v", err)
	}
}

func TestHistoryTransferSingleUseAcrossConnections(t *testing.T) {
	t.Parallel()
	db, seller := historySeller(t)
	ctx := t.Context()
	if _, _, err := db.ForCar(seller).CreateReading(ctx, 12000, "2024-01-10"); err != nil {
		t.Fatal(err)
	}
	token := offerHistory(t, db, seller)
	other, err := Open(ctx, db.Target())
	if err != nil {
		t.Fatal(err)
	}
	defer other.DB.Close()
	results := make(chan error, 2)
	for i, conn := range []*Store{db, other} {
		go func() {
			_, _, err := conn.AcceptGuestHistoryTransfer(ctx, int64(200+i), "Покупатель", token)
			results <- err
		}()
	}
	a, b := <-results, <-results
	if !(a == nil && errors.Is(b, ErrNotFound) || b == nil && errors.Is(a, ErrNotFound)) {
		t.Fatalf("concurrent results: %v %v", a, b)
	}
	if n := migrationValue[int](t, db, "SELECT COUNT(*) FROM users"); n != 2 {
		t.Fatalf("created %d users", n)
	}
}

func TestSubscriptionHistoryTransferPermissions(t *testing.T) {
	t.Parallel()
	db, seller := historySeller(t)
	ctx := t.Context()
	if _, _, err := db.ForCar(seller).CreateReading(ctx, 12000, "2024-01-10"); err != nil {
		t.Fatal(err)
	}
	token := offerHistory(t, db, seller)
	db.SetOwnerTelegramID(202)
	if id, err := db.HistoryTransferOwnerID(ctx, token, 0); err != nil || id != seller.UserID {
		t.Fatalf("transfer owner = %d, %v", id, err)
	}
	owner, err := db.EnsureUserWithDefaultCar(ctx, 202, "Владелец")
	if err != nil || owner.CarLimit != domain.UnlimitedCarLimit || owner.InvitesLeft != nil {
		t.Fatalf("owner = %+v, %v", owner, err)
	}
	var extra domain.CarOption
	for range domain.ClubCarLimit + 1 {
		extra, err = db.CreateCar(ctx, owner.ID, "Авто")
		if err != nil {
			t.Fatal(err)
		}
	}
	if err = db.ArchiveCar(ctx, owner.ID, extra.ID); err != nil {
		t.Fatal(err)
	}
	if err = db.UnarchiveCar(ctx, owner.ID, extra.ID); err != nil {
		t.Fatal(err)
	}
	former, err := db.EnsureUserWithDefaultCar(ctx, 303, "Бывший участник")
	if err != nil {
		t.Fatal(err)
	}
	expire := func(id int64) {
		t.Helper()
		for _, joined := range []bool{true, false} {
			if err = db.SaveChannelMember(ctx, id, joined, domain.Timestamp()); err != nil {
				t.Fatal(err)
			}
		}
	}
	expire(former.TelegramID)
	if _, _, err := db.AcceptGuestHistoryTransfer(ctx, former.TelegramID, "", token); !errors.Is(err, domain.ErrAccessReadOnly) {
		t.Fatalf("buyer regained write access: %v", err)
	}
	expire(101)
	if _, err := db.AcceptHistoryTransfer(ctx, owner.ID, token); !errors.Is(err, domain.ErrAccessReadOnly) {
		t.Fatalf("archived a read-only seller's car: %v", err)
	}
	if err := db.SaveChannelMember(ctx, 101, true, domain.Timestamp()); err != nil {
		t.Fatal(err)
	}
	if _, err := db.AcceptHistoryTransfer(ctx, owner.ID, token); err != nil {
		t.Fatalf("owner could not accept after renewal: %v", err)
	}
}

func TestSelectiveHistoryTransfer(t *testing.T) {
	t.Parallel()
	db, seller := historySeller(t)
	ctx := t.Context()
	buyer, err := db.EnsureDevGuest(ctx, 202, "Buyer")
	if err != nil {
		t.Fatal(err)
	}
	migrationExec(t, db, `
		INSERT INTO service_logs (id, car_id, kind, title, amount_kopecks, comment, done_date, created_at, updated_at)
		VALUES (10, 1, 'repair', 'private-title', 66000, 'private-note', '2024-03-01', '2024-03-02', '2024-03-02'),
		       (11, 1, 'service', 'unselected', NULL, '', '2024-04-01', '2024-04-02', '2024-04-02');
		INSERT INTO attachments (car_id, service_log_id, file_path, original_name, content_type, size_bytes, created_at)
		VALUES (1, 10, 'private-path', 'private-name', 'application/pdf', 100, '2024-03-02');
		INSERT INTO odometer_readings (id, car_id, odometer_km, recorded_date, source, created_at)
		VALUES (20, 1, 51500, '2024-03-03', 'manual', '2024-03-03'),
		       (21, 1, 52500, '2024-04-03', 'manual', '2024-04-03'),
		       (22, 1, 51600, '2024-03-04', 'service', '2024-03-04'),
		       (23, 1, 51700, '2024-03-05', 'manual', '2024-03-05T14:16:00Z');
		UPDATE odometer_readings SET service_log_id = 10 WHERE id = 22;
		UPDATE odometer_readings SET mcp_request_key = 'private-sensor-key' WHERE id = 23;
		INSERT INTO car_telemetry_events (car_id, source, observed_at, odometer_km, dtc_codes, external_id, created_at)
		VALUES (1, 'home_assistant', '2024-03-05T14:15:00.000000000Z', 51700, '[]', 'private-sensor-key', '2024-03-05T14:16:00Z');`)
	input := HistorySelectionInput{RecipientID: buyer.ID, WorkIDs: []int64{10}, ReadingIDs: []int64{20, 22, 23}}
	offer := func() string {
		t.Helper()
		token, err := db.CreateSelectiveHistoryTransfer(ctx, seller.UserID, seller.CarID, input)
		if err != nil {
			t.Fatal(err)
		}
		return token
	}
	unavailable := func(token string) {
		t.Helper()
		if _, err := db.PreviewHistoryTransfer(ctx, token, buyer.ID); !errors.Is(err, ErrNotFound) {
			t.Fatalf("preview of invalid offer: %v", err)
		}
		if _, err := db.AcceptHistoryTransfer(ctx, buyer.ID, token); !errors.Is(err, ErrNotFound) {
			t.Fatalf("acceptance of invalid offer: %v", err)
		}
	}
	old := offer()
	replacement := offer()
	if active, legacy, err := db.HistoryTransferState(ctx, seller.UserID, seller.CarID); err != nil || !active || legacy {
		t.Fatalf("selected pending offer: %t %t %v", active, legacy, err)
	}
	unavailable(old)
	if err := db.RevokeHistoryTransfer(ctx, seller.UserID, seller.CarID); err != nil {
		t.Fatal(err)
	}
	unavailable(replacement)
	expired := offer()
	migrationExec(t, db, "UPDATE history_transfers SET expires_at = ?", time.Now().Unix()-1)
	unavailable(expired)
	if err := db.RevokeHistoryTransfer(ctx, seller.UserID, seller.CarID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expired offer reported canceled: %v", err)
	}

	token := offer()
	if preview, err := db.PreviewHistoryTransfer(ctx, token, 0); err != nil || !preview.SignIn || preview.Name != "" || len(preview.Records) != 0 {
		t.Fatalf("anonymous preview: %+v, %v", preview, err)
	}
	if _, err := db.PreviewHistoryTransfer(ctx, token, seller.UserID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("wrong account preview: %v", err)
	}
	if _, err := db.AcceptHistoryTransfer(ctx, seller.UserID, token); !errors.Is(err, ErrNotFound) {
		t.Fatalf("wrong account accept: %v", err)
	}
	if _, _, err := db.AcceptGuestHistoryTransfer(ctx, 202, "Buyer", token); !errors.Is(err, ErrNotFound) {
		t.Fatalf("legacy guest accepted a bound offer: %v", err)
	}
	preview, err := db.PreviewHistoryTransfer(ctx, token, buyer.ID)
	if err != nil || len(preview.Records) != 4 || preview.Records[0].Source != "home_assistant" ||
		preview.Records[1].Source != "service" || preview.Records[2].Source != "manual" ||
		preview.Records[3].Kind != "repair" || preview.Records[3].Source != "attachment" ||
		preview.Records[0].Archived || preview.Records[3].Archived {
		t.Fatalf("recipient preview: %+v, %v", preview, err)
	}
	previewJSON, err := json.Marshal(preview)
	if err != nil || strings.Contains(string(previewJSON), "private-sensor-key") || strings.Contains(string(previewJSON), "14:15") {
		t.Fatalf("recipient preview leaked capture metadata: %s, %v", previewJSON, err)
	}
	migrationExec(t, db, "UPDATE service_logs SET done_date = '2024-03-02' WHERE id = 10")
	if n := migrationValue[int](t, db, "SELECT COUNT(*) FROM service_logs WHERE car_id <> 1"); n != 0 {
		t.Fatalf("preview created %d records", n)
	}
	car, err := db.AcceptHistoryTransfer(ctx, buyer.ID, token)
	if err != nil {
		t.Fatal(err)
	}
	unavailable(token)
	if err := db.RevokeHistoryTransfer(ctx, seller.UserID, seller.CarID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("accepted offer reported canceled: %v", err)
	}
	scope, err := db.AuthorizeCar(ctx, buyer.ID, car.ID, PermRead)
	if err != nil {
		t.Fatal(err)
	}
	book, err := db.ForCar(scope).ServiceBook(ctx)
	if err != nil || len(book.Works) != 1 || book.Works[0].DoneDate != "2024-03-01" ||
		book.Works[0].Title == "private-title" || book.Works[0].Comment != "" ||
		book.Works[0].AmountKopecks != nil || len(book.Works[0].Attachments) != 0 || book.Works[0].Archived ||
		len(book.Readings) != 3 || book.Readings[0].OdometerKm != 51700 || book.Readings[0].Archived ||
		book.Readings[0].CaptureSource != domain.TelemetryHomeAssistant || book.Readings[0].ObservedAt != "" ||
		book.Readings[1].Source != "service" || book.Readings[2].Source != "manual" || book.Car.VIN != "" || book.Car.Plate != "" {
		t.Fatalf("recipient copy: %+v, %v", book, err)
	}
	readings, err := db.ForCar(scope).Readings(ctx)
	if err != nil || len(readings) != 3 || readings[0].CaptureSource != domain.TelemetryHomeAssistant ||
		readings[0].ObservedAt != "" || strings.Contains(readings[0].CreatedAt, "14:16") ||
		readings[1].Source != "service" || readings[1].ServiceLogID != nil || readings[2].Source != "manual" {
		t.Fatalf("recipient journal: %+v, %v", readings, err)
	}
	if _, err := db.AuthorizeCar(ctx, seller.UserID, car.ID, PermRead); !errors.Is(err, ErrNotFound) {
		t.Fatalf("seller can access recipient car: %v", err)
	}
	if _, err := db.AuthorizeCar(ctx, buyer.ID, seller.CarID, PermRead); !errors.Is(err, ErrNotFound) {
		t.Fatalf("recipient can access seller car: %v", err)
	}
	if n := migrationValue[int](t, db, "SELECT COUNT(*) FROM cars WHERE id = 1 AND archived_at IS NULL"); n != 1 {
		t.Fatal("seller car was archived")
	}
	if n := migrationValue[int](t, db, "SELECT COUNT(*) FROM service_logs WHERE car_id = 1"); n != 2 {
		t.Fatal("seller works changed")
	}
	if n := migrationValue[int](t, db, "SELECT COUNT(*) FROM attachments WHERE car_id = 1"); n != 1 {
		t.Fatal("seller attachment changed")
	}
}
