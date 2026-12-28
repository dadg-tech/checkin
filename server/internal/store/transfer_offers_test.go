package store

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func boolPtr(v bool) *bool { return &v }

func seedTransferOfferHistory(t *testing.T, db *Store) {
	t.Helper()
	migrationExec(t, db, `
		INSERT INTO expenses (id, car_id, entry_date, category, amount_kopecks, comment, source, ofd_fiscal_key, created_at, updated_at)
		VALUES (10, 1, '2024-04-10', 'service', 120000, 'private-expense-note', 'qr', '9960440300123456:12345:987654321', '2024-05-01', '2024-05-01');
		INSERT INTO maintenance_items (id, car_id, kind, title, notes, interval_km, remind_days_before, remind_km_before,
			created_at, updated_at, expected_amount_kopecks)
		VALUES (21, 1, 'service', 'ТО 1HGCM82650A000000', 'private-maintenance-note', 12000, 5, 300, '2024-05-01', '2024-05-01', 50000);
		INSERT INTO service_logs (id, car_id, kind, title, done_date, odometer_km, amount_kopecks, comment,
			maintenance_item_id, expense_id, created_at, updated_at)
		VALUES (31, 1, 'service', 'Замена масла 1HGCM82650A000000', '2024-04-10', 21000, 120000, 'private-service-note',
			21, 10, '2024-05-01', '2024-05-01');
		INSERT INTO attachments (car_id, service_log_id, file_path, original_name, content_type, size_bytes, created_at)
		VALUES (1, 31, 'private-file.pdf', 'private-file.pdf', 'application/pdf', 100, '2024-05-01');
		INSERT INTO installed_parts (car_id, id, service_log_id, zone, name, name_key, sku, amount_kopecks, purchase_url)
		VALUES (1, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 31, 'engine', 'Фильтр 1HGCM82650A000000', 'фильтр', 'OF-7', 90000, 'https://private.example');
		INSERT INTO warranties (car_id, id, service_log_id, title, start_date, months, start_km, distance_km)
		VALUES (1, 'warranty-1', 31, 'Гарантия 1HGCM82650A000000', '2024-04-10', 12, 21000, 10000);
		INSERT INTO odometer_readings (car_id, odometer_km, recorded_date, source, expense_id, created_at)
		VALUES (1, 21000, '2024-04-10', 'expense', 10, '2024-05-01'),
		       (1, 24000, '2024-07-20', 'manual', NULL, '2024-07-20');
		UPDATE cars SET odometer_km = 24000 WHERE id = 1;
	`)
}

func TestTransferOfferPreviewPrivacyAndAcceptance(t *testing.T) {
	t.Parallel()
	db, seller := historySeller(t)
	ctx := t.Context()
	seedTransferOfferHistory(t, db)
	migrationExec(t, db, `UPDATE cars SET name = ?, spec = ? WHERE id = ?`,
		"BMW X3 А123ВС77 buyer@example.com", "G01 +7 999 123-45-67", seller.CarID)
	buyer, err := db.EnsureDevGuest(ctx, 202, "Покупатель")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.CreateTransferOffer(WithActor(ctx, buyer.ID), seller.UserID, seller.CarID, TransferOfferInput{}); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("editor created offer: %v", err)
	}
	created, err := db.CreateTransferOffer(ctx, seller.UserID, seller.CarID, TransferOfferInput{})
	if err != nil || len(created.Token) != 43 || created.Status != "active" ||
		!created.IncludeServiceHistory || created.IncludeMaintenancePlan || created.IncludeParts ||
		created.IncludeWarranties || created.IncludeAmounts || created.IncludeNotes {
		t.Fatalf("created offer = %+v, %v", created, err)
	}
	offers, err := db.TransferOffers(ctx, seller.UserID, seller.CarID)
	if err != nil || len(offers) != 1 || offers[0].ID != created.ID {
		t.Fatalf("offers = %+v, %v", offers, err)
	}
	offersJSON, err := json.Marshal(offers)
	if err != nil || strings.Contains(string(offersJSON), created.Token) || strings.Contains(string(offersJSON), "token") {
		t.Fatalf("list leaked raw token: %s, %v", offersJSON, err)
	}
	preview, err := db.TransferOfferPreview(ctx, created.Token)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(preview.Car.Name, "BMW X3") || strings.Contains(preview.Car.Name, "123") ||
		strings.Contains(preview.Car.Name, "buyer@example.com") || strings.Contains(preview.Car.Spec, "123") ||
		strings.Contains(preview.Car.Spec, "+7") || preview.Car.MaskedVIN != "1HG••••••••••0000" ||
		preview.Car.OdometerKm != 24000 || preview.Status != "active" ||
		!preview.Scope.IncludeServiceHistory || preview.Scope.IncludeAmounts || preview.Scope.IncludeNotes ||
		preview.TotalAmountKopecks != nil || preview.TransparencyIndex.Total != 3 ||
		preview.TransparencyIndex.Breakdown.VerifiedOFD != 2 ||
		preview.TransparencyIndex.Breakdown.SelfReported != 1 ||
		preview.TransparencyIndex.Score <= 0 {
		t.Fatalf("preview = %+v", preview)
	}
	previewJSON, err := json.Marshal(preview)
	if err != nil {
		t.Fatal(err)
	}
	for _, private := range []string{"private", "120000", "1HGCM82650A000000", "А123ВС77", "private-file.pdf", "buyer@example.com", "+7 999 123-45-67"} {
		if strings.Contains(string(previewJSON), private) {
			t.Fatalf("preview leaked %q: %s", private, previewJSON)
		}
	}
	detailed, err := db.CreateTransferOffer(ctx, seller.UserID, seller.CarID, TransferOfferInput{
		IncludeMaintenancePlan: boolPtr(true), IncludeParts: boolPtr(true), IncludeWarranties: boolPtr(true),
		IncludeAmounts: boolPtr(true), IncludeNotes: boolPtr(true),
	})
	if err != nil {
		t.Fatal(err)
	}
	detailedPreview, err := db.TransferOfferPreview(ctx, detailed.Token)
	if err != nil || !detailedPreview.Scope.IncludeAmounts || !detailedPreview.Scope.IncludeNotes ||
		detailedPreview.TotalAmountKopecks == nil || *detailedPreview.TotalAmountKopecks != 120000 {
		t.Fatalf("detailed preview = %+v, %v", detailedPreview, err)
	}
	if _, err := db.AcceptTransferOffer(ctx, seller.UserID, created.Token); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("self accept: %v", err)
	}
	car, err := db.AcceptTransferOffer(ctx, buyer.ID, created.Token)
	if err != nil || car.AccessRole != "owner" || !car.WritesAllowed || strings.Contains(car.Name, "123") {
		t.Fatalf("accepted car = %+v, %v", car, err)
	}
	replay, err := db.AcceptTransferOffer(ctx, buyer.ID, created.Token)
	if err != nil || replay.ID != car.ID {
		t.Fatalf("idempotent replay = %+v, %v", replay, err)
	}
	if car.Currency == "" || car.Currency != replay.Currency {
		t.Fatalf("first accept currency = %q, replay currency = %q", car.Currency, replay.Currency)
	}
	other, err := db.EnsureDevGuest(ctx, 203, "Другой")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.AcceptTransferOffer(ctx, other.ID, created.Token); !errors.Is(err, ErrTransferOfferUnavailable) {
		t.Fatalf("second buyer accepted: %v", err)
	}
	if n := migrationValue[int](t, db, `SELECT COUNT(*) FROM cars WHERE id = ? AND archived_at IS NOT NULL`, seller.CarID); n != 1 {
		t.Fatal("seller car was not archived")
	}
	if n := migrationValue[int](t, db, `SELECT COUNT(*) FROM car_transfer_offers WHERE id = ? AND status = 'accepted' AND accepted_car_id = ?`, created.ID, car.ID); n != 1 {
		t.Fatal("offer was not marked accepted")
	}
	if n := migrationValue[int](t, db, `SELECT COUNT(*) FROM car_transfer_offers WHERE id = ? AND status = 'revoked'`, detailed.ID); n != 1 {
		t.Fatal("other active offer was not revoked")
	}
	for _, check := range []struct {
		query string
		want  int
	}{
		{`SELECT COUNT(*) FROM service_logs WHERE car_id = ? AND comment = '' AND amount_kopecks IS NULL AND title NOT LIKE '%1HGCM%'`, 1},
		{`SELECT COUNT(*) FROM maintenance_items WHERE car_id = ?`, 0},
		{`SELECT COUNT(*) FROM installed_parts WHERE car_id = ?`, 0},
		{`SELECT COUNT(*) FROM warranties WHERE car_id = ?`, 0},
		{`SELECT COUNT(*) FROM attachments WHERE car_id = ?`, 0},
		{`SELECT COUNT(*) FROM expenses WHERE car_id = ?`, 0},
		{`SELECT COUNT(*) FROM odometer_readings WHERE car_id = ?`, 2},
	} {
		if got := migrationValue[int](t, db, check.query, car.ID); got != check.want {
			t.Errorf("%s = %d, want %d", check.query, got, check.want)
		}
	}
	if n := migrationValue[int](t, db, `SELECT COUNT(*) FROM cars WHERE id = ? AND vin = '' AND plate = '' AND photo_path IS NULL`, car.ID); n != 1 {
		t.Fatal("buyer car inherited private identity fields")
	}
	if n := migrationValue[int](t, db, `SELECT COUNT(*) FROM service_logs WHERE car_id = ? AND comment = 'private-service-note'`, seller.CarID); n != 1 {
		t.Fatal("seller history changed")
	}
	assertMigrationForeignKeys(t, db)
}

func TestTransferOfferCopiesIncludedScope(t *testing.T) {
	t.Parallel()
	db, seller := historySeller(t)
	ctx := t.Context()
	seedTransferOfferHistory(t, db)
	created, err := db.CreateTransferOffer(ctx, seller.UserID, seller.CarID, TransferOfferInput{
		IncludeServiceHistory: boolPtr(true), IncludeMaintenancePlan: boolPtr(true),
		IncludeParts: boolPtr(true), IncludeWarranties: boolPtr(true),
		IncludeAmounts: boolPtr(true), IncludeNotes: boolPtr(true),
	})
	if err != nil {
		t.Fatal(err)
	}
	buyer, err := db.EnsureDevGuest(ctx, 302, "Покупатель")
	if err != nil {
		t.Fatal(err)
	}
	car, err := db.AcceptTransferOffer(ctx, buyer.ID, created.Token)
	if err != nil {
		t.Fatal(err)
	}
	if n := migrationValue[int](t, db, `SELECT COUNT(*) FROM service_logs WHERE car_id = ? AND comment = 'private-service-note' AND amount_kopecks = 120000 AND title NOT LIKE '%1HGCM%'`, car.ID); n != 1 {
		t.Fatalf("service log copy = %d", n)
	}
	if n := migrationValue[int](t, db, `SELECT COUNT(*) FROM maintenance_items WHERE car_id = ? AND notes = 'private-maintenance-note' AND expected_amount_kopecks = 50000`, car.ID); n != 1 {
		t.Fatalf("maintenance copy = %d", n)
	}
	if n := migrationValue[int](t, db, `SELECT COUNT(*) FROM installed_parts WHERE car_id = ? AND sku = 'OF-7' AND amount_kopecks IS NULL AND purchase_url = '' AND name NOT LIKE '%1HGCM%'`, car.ID); n != 1 {
		t.Fatalf("parts copy = %d", n)
	}
	if n := migrationValue[int](t, db, `SELECT COUNT(*) FROM warranties WHERE car_id = ? AND title NOT LIKE '%1HGCM%' AND expense_id IS NULL`, car.ID); n != 1 {
		t.Fatalf("warranty copy = %d", n)
	}
	if n := migrationValue[int](t, db, `SELECT COUNT(*) FROM attachments WHERE car_id = ?`, car.ID); n != 0 {
		t.Fatalf("attachments copied = %d", n)
	}
	if n := migrationValue[int](t, db, `SELECT COUNT(*) FROM expenses WHERE car_id = ?`, car.ID); n != 0 {
		t.Fatalf("expenses copied = %d", n)
	}
	if n := migrationValue[int](t, db, `SELECT COUNT(*) FROM cars WHERE id = ? AND vin = '' AND plate = '' AND photo_path IS NULL`, car.ID); n != 1 {
		t.Fatal("buyer car copied identity fields")
	}
	assertMigrationForeignKeys(t, db)
}

func TestTransferOfferPreservesSourceCurrencyWithAmounts(t *testing.T) {
	t.Parallel()
	setup := func(t *testing.T) (*Store, domain.CarScope) {
		t.Helper()
		db, seller := historySeller(t)
		seedTransferOfferHistory(t, db)
		migrationExec(t, db, `UPDATE cars SET name = 'BMW X3', currency = 'USD' WHERE id = ?`, seller.CarID)
		return db, seller
	}
	assertCurrencyAndAmounts := func(t *testing.T, db *Store, car domain.CarOption) {
		t.Helper()
		if car.Currency != "USD" || migrationValue[string](t, db, `SELECT currency FROM cars WHERE id = ?`, car.ID) != "USD" {
			t.Fatalf("buyer currency = %q (car %+v)", car.Currency, car)
		}
		if n := migrationValue[int](t, db, `SELECT COUNT(*) FROM service_logs WHERE car_id = ? AND amount_kopecks = 120000`, car.ID); n != 1 {
			t.Fatalf("service log amount not copied: %d", n)
		}
		if n := migrationValue[int](t, db, `SELECT COUNT(*) FROM maintenance_items WHERE car_id = ? AND expected_amount_kopecks = 50000`, car.ID); n != 1 {
			t.Fatalf("maintenance amount not copied: %d", n)
		}
	}

	t.Run("new_car", func(t *testing.T) {
		t.Parallel()
		db, seller := setup(t)
		ctx := t.Context()
		buyerID := migrationValue[domain.UserID](t, db, `
			INSERT INTO users(telegram_id, display_name, created_at, updated_at)
			VALUES (?, 'Новый покупатель', '2026-01-01', '2026-01-01') RETURNING id`, 405)
		buyer, err := db.EnsureDevGuest(ctx, 405, "Новый покупатель")
		if err != nil || buyer.ID != buyerID {
			t.Fatalf("buyer = %+v, %v", buyer, err)
		}
		created, err := db.CreateTransferOffer(ctx, seller.UserID, seller.CarID, TransferOfferInput{
			IncludeMaintenancePlan: boolPtr(true), IncludeAmounts: boolPtr(true),
		})
		if err != nil {
			t.Fatal(err)
		}
		car, err := db.AcceptTransferOffer(ctx, buyer.ID, created.Token)
		if err != nil {
			t.Fatal(err)
		}
		assertCurrencyAndAmounts(t, db, car)
	})

	t.Run("reused_placeholder", func(t *testing.T) {
		t.Parallel()
		db, seller := setup(t)
		ctx := t.Context()
		buyer, err := db.EnsureDevGuest(ctx, 402, "Покупатель")
		if err != nil {
			t.Fatal(err)
		}
		placeholderID := migrationValue[domain.CarID](t, db, `
			SELECT id FROM cars WHERE user_id = ? AND archived_at IS NULL`, buyer.ID)
		created, err := db.CreateTransferOffer(ctx, seller.UserID, seller.CarID, TransferOfferInput{
			IncludeMaintenancePlan: boolPtr(true), IncludeAmounts: boolPtr(true),
		})
		if err != nil {
			t.Fatal(err)
		}
		car, err := db.AcceptTransferOffer(ctx, buyer.ID, created.Token)
		if err != nil {
			t.Fatal(err)
		}
		if car.ID != placeholderID {
			t.Fatalf("placeholder not reused: car=%d placeholder=%d", car.ID, placeholderID)
		}
		assertCurrencyAndAmounts(t, db, car)
	})
}

func TestTransferOfferRevocationExpiryAndDoubleAcceptRace(t *testing.T) {
	t.Parallel()
	db, seller := historySeller(t)
	ctx := t.Context()
	if _, _, err := db.ForCar(seller).CreateReading(ctx, 12000, "2024-01-10"); err != nil {
		t.Fatal(err)
	}
	revoked, err := db.CreateTransferOffer(ctx, seller.UserID, seller.CarID, TransferOfferInput{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.RevokeTransferOffer(ctx, seller.UserID, seller.CarID, revoked.ID); err != nil {
		t.Fatal(err)
	}
	if err := db.RevokeTransferOffer(ctx, seller.UserID, seller.CarID, revoked.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("second revoke: %v", err)
	}
	if _, err := db.TransferOfferPreview(ctx, revoked.Token); !errors.Is(err, ErrNotFound) {
		t.Fatalf("revoked preview: %v", err)
	}
	if _, err := db.AcceptTransferOffer(ctx, seller.UserID, revoked.Token); !errors.Is(err, ErrTransferOfferUnavailable) {
		t.Fatalf("revoked accept: %v", err)
	}
	expired, err := db.CreateTransferOffer(ctx, seller.UserID, seller.CarID, TransferOfferInput{})
	if err != nil {
		t.Fatal(err)
	}
	migrationExec(t, db, `UPDATE car_transfer_offers SET expires_at = ? WHERE id = ?`, time.Now().Unix()-1, expired.ID)
	if _, err := db.TransferOfferPreview(ctx, expired.Token); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expired preview: %v", err)
	}
	if _, err := db.AcceptTransferOffer(ctx, seller.UserID, expired.Token); !errors.Is(err, ErrTransferOfferUnavailable) {
		t.Fatalf("expired accept: %v", err)
	}
	offers, err := db.TransferOffers(ctx, seller.UserID, seller.CarID)
	if err != nil || len(offers) != 2 || offers[0].Status != "expired" || offers[1].Status != "revoked" {
		t.Fatalf("statuses = %+v, %v", offers, err)
	}

	race, err := db.CreateTransferOffer(ctx, seller.UserID, seller.CarID, TransferOfferInput{})
	if err != nil {
		t.Fatal(err)
	}
	first, err := db.EnsureDevGuest(ctx, 401, "Первый")
	if err != nil {
		t.Fatal(err)
	}
	second, err := db.EnsureDevGuest(ctx, 402, "Второй")
	if err != nil {
		t.Fatal(err)
	}
	other, err := Open(ctx, db.Target())
	if err != nil {
		t.Fatal(err)
	}
	defer other.DB.Close()
	results := make(chan error, 2)
	go func() {
		_, err := db.AcceptTransferOffer(ctx, first.ID, race.Token)
		results <- err
	}()
	go func() {
		_, err := other.AcceptTransferOffer(ctx, second.ID, race.Token)
		results <- err
	}()
	a, b := <-results, <-results
	if !(a == nil && errors.Is(b, ErrTransferOfferUnavailable) || b == nil && errors.Is(a, ErrTransferOfferUnavailable)) {
		t.Fatalf("concurrent results = %v, %v", a, b)
	}
	if n := migrationValue[int](t, db, `SELECT COUNT(*) FROM car_transfer_offers WHERE id = ? AND status = 'accepted' AND buyer_user_id IS NOT NULL AND accepted_car_id IS NOT NULL`, race.ID); n != 1 {
		t.Fatal("race did not leave exactly one accepted offer")
	}
	if n := migrationValue[int](t, db, `SELECT COUNT(*) FROM cars WHERE id = ? AND archived_at IS NOT NULL`, seller.CarID); n != 1 {
		t.Fatal("seller car not archived after race")
	}
	if n := migrationValue[int](t, db, `SELECT COUNT(*) FROM odometer_readings WHERE car_id <> ? AND odometer_km = 12000`, seller.CarID); n != 1 {
		t.Fatalf("copied readings = %d, want 1", n)
	}
	assertMigrationForeignKeys(t, db)
}

func TestTransferOfferPreviewRequiresValidOFDKey(t *testing.T) {
	t.Parallel()
	db, seller := historySeller(t)
	ctx := t.Context()
	migrationExec(t, db, `
		INSERT INTO expenses (id, car_id, entry_date, category, amount_kopecks, comment, source, ofd_fiscal_key, created_at, updated_at)
		VALUES (10, 1, '2024-04-10', 'service', 120000, 'private', 'qr', 'fiscal-1', '2024-05-01', '2024-05-01');
		INSERT INTO service_logs (id, car_id, kind, title, done_date, odometer_km, amount_kopecks, comment, expense_id, created_at, updated_at)
		VALUES (31, 1, 'service', 'Замена масла', '2024-04-10', 21000, 120000, 'private', 10, '2024-05-01', '2024-05-01');
		INSERT INTO odometer_readings (car_id, odometer_km, recorded_date, source, expense_id, created_at)
		VALUES (1, 21000, '2024-04-10', 'expense', 10, '2024-05-01');
	`)
	created, err := db.CreateTransferOffer(ctx, seller.UserID, seller.CarID, TransferOfferInput{})
	if err != nil {
		t.Fatal(err)
	}
	preview, err := db.TransferOfferPreview(ctx, created.Token)
	if err != nil {
		t.Fatal(err)
	}
	if preview.TransparencyIndex.Total != 2 || preview.TransparencyIndex.Breakdown.VerifiedOFD != 0 ||
		preview.TransparencyIndex.Breakdown.SelfReported != 2 || preview.TransparencyIndex.Score != 35 {
		t.Fatalf("invalid OFD key transparency = %+v", preview.TransparencyIndex)
	}
	migrationExec(t, db, `UPDATE expenses SET ofd_fiscal_key = '9960440300123456:12345:987654321' WHERE id = 10`)
	preview, err = db.TransferOfferPreview(ctx, created.Token)
	if err != nil {
		t.Fatal(err)
	}
	if preview.TransparencyIndex.Total != 2 || preview.TransparencyIndex.Breakdown.VerifiedOFD != 2 ||
		preview.TransparencyIndex.Breakdown.SelfReported != 0 || preview.TransparencyIndex.Score != 100 {
		t.Fatalf("valid OFD key transparency = %+v", preview.TransparencyIndex)
	}
}

func TestTransferOfferArchiveRevokesActiveOffers(t *testing.T) {
	t.Parallel()
	db, seller := historySeller(t)
	ctx := t.Context()
	created, err := db.CreateTransferOffer(ctx, seller.UserID, seller.CarID, TransferOfferInput{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.ArchiveCar(ctx, seller.UserID, seller.CarID); err != nil {
		t.Fatal(err)
	}
	offers, err := db.TransferOffers(ctx, seller.UserID, seller.CarID)
	if err != nil || len(offers) != 1 || offers[0].Status != "revoked" {
		t.Fatalf("archived offers = %+v, %v", offers, err)
	}
	if _, err := db.TransferOfferPreview(ctx, created.Token); !errors.Is(err, ErrNotFound) {
		t.Fatalf("archived preview err = %v", err)
	}
	if err := db.UnarchiveCar(ctx, seller.UserID, seller.CarID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.TransferOfferPreview(ctx, created.Token); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unarchived preview revived link: %v", err)
	}
	buyer, err := db.EnsureDevGuest(ctx, 210, "Покупатель")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.AcceptTransferOffer(ctx, buyer.ID, created.Token); !errors.Is(err, ErrTransferOfferUnavailable) {
		t.Fatalf("unarchived accept revived link: %v", err)
	}
}

func TestTransferOfferConcurrentDifferentTokensSameCar(t *testing.T) {
	t.Parallel()
	db, seller := historySeller(t)
	ctx := t.Context()
	if _, _, err := db.ForCar(seller).CreateReading(ctx, 12000, "2024-01-10"); err != nil {
		t.Fatal(err)
	}
	one, err := db.CreateTransferOffer(ctx, seller.UserID, seller.CarID, TransferOfferInput{})
	if err != nil {
		t.Fatal(err)
	}
	two, err := db.CreateTransferOffer(ctx, seller.UserID, seller.CarID, TransferOfferInput{})
	if err != nil {
		t.Fatal(err)
	}
	first, err := db.EnsureDevGuest(ctx, 501, "Первый")
	if err != nil {
		t.Fatal(err)
	}
	second, err := db.EnsureDevGuest(ctx, 502, "Второй")
	if err != nil {
		t.Fatal(err)
	}
	other, err := Open(ctx, db.Target())
	if err != nil {
		t.Fatal(err)
	}
	defer other.DB.Close()
	results := make(chan error, 2)
	go func() {
		_, err := db.AcceptTransferOffer(ctx, first.ID, one.Token)
		results <- err
	}()
	go func() {
		_, err := other.AcceptTransferOffer(ctx, second.ID, two.Token)
		results <- err
	}()
	a, b := <-results, <-results
	if !(a == nil && errors.Is(b, ErrTransferOfferUnavailable) || b == nil && errors.Is(a, ErrTransferOfferUnavailable)) {
		t.Fatalf("concurrent different-token results = %v, %v", a, b)
	}
	if n := migrationValue[int](t, db, `SELECT COUNT(*) FROM car_transfer_offers WHERE car_id = ? AND status = 'accepted'`, seller.CarID); n != 1 {
		t.Fatalf("accepted offers = %d, want 1", n)
	}
	if n := migrationValue[int](t, db, `SELECT COUNT(*) FROM car_transfer_offers WHERE car_id = ? AND status = 'active'`, seller.CarID); n != 0 {
		t.Fatalf("active offers = %d, want 0", n)
	}
	if n := migrationValue[int](t, db, `SELECT COUNT(*) FROM cars WHERE id = ? AND archived_at IS NOT NULL`, seller.CarID); n != 1 {
		t.Fatal("seller car not archived after concurrent acceptance")
	}
	assertMigrationForeignKeys(t, db)
}

func TestTransferOfferMigrationDownAndUp(t *testing.T) {
	t.Parallel()
	db, provider := migrationDB(t, 137)
	ctx := t.Context()
	if _, err := provider.DownTo(ctx, 137); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `SELECT COUNT(*) FROM car_transfer_offers`); err == nil {
		t.Fatal("car_transfer_offers still exists after down migration")
	}
	if _, err := provider.Up(ctx); err != nil {
		t.Fatal(err)
	}
	if n := migrationValue[int](t, db, `SELECT COUNT(*) FROM car_transfer_offers`); n != 0 {
		t.Fatalf("rows after up = %d", n)
	}
	assertMigrationForeignKeys(t, db)
}
