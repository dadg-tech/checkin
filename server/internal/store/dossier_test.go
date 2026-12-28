package store

import (
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

func TestDossierLinkLifecycle(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	ctx := t.Context()
	owner := provisionTestCar(t, db, 1001)
	other := provisionTestCar(t, db, 1002)
	if token, err := owner.DossierActive(ctx); err != nil || token {
		t.Fatalf("new car unexpectedly shared: %t %v", token, err)
	}
	token, err := owner.ShareDossier(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if raw, err := base64.RawURLEncoding.DecodeString(token); err != nil || len(raw) != 32 {
		t.Fatalf("invalid token format %q", token)
	}
	old := token
	token, err = owner.ShareDossier(ctx)
	if err != nil || token == old {
		t.Fatalf("link not rotated: %v", err)
	}
	if _, err := db.Dossier(ctx, old, domain.Today()); !errors.Is(err, ErrNotFound) {
		t.Fatalf("replaced token: %v", err)
	}
	if got, err := owner.DossierActive(ctx); err != nil || !got {
		t.Fatalf("owner link: %t %v", got, err)
	}
	if got, err := other.DossierActive(ctx); err != nil || got {
		t.Fatalf("other car link: %t %v", got, err)
	}
	editor := db.ForCar(domain.CarScope{
		CarID: owner.scope.CarID, UserID: owner.scope.UserID, ActorID: other.scope.UserID, Role: string(domain.RoleEditor),
	})
	if _, err := editor.DossierActive(ctx); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("editor read token: %v", err)
	}
	if _, err := editor.ShareDossier(ctx); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("editor issued token: %v", err)
	}
	if err := editor.RevokeDossier(ctx); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("editor revoked link: %v", err)
	}
	if err := other.RevokeDossier(ctx); err != nil {
		t.Fatal(err)
	}
	d, err := db.Dossier(ctx, token, domain.Today())
	if err != nil || d.LiveSince != "" || d.LiveCount != 0 || len(d.TireSets) != 0 {
		t.Fatalf("empty car: %+v, %v", d, err)
	}
	for range 2 {
		if err := owner.RevokeDossier(ctx); err != nil {
			t.Fatal(err)
		}
	}
	fresh, err := owner.ShareDossier(ctx)
	if err != nil || fresh == token {
		t.Fatalf("old link reused: %q %v", fresh, err)
	}
	if err := db.ArchiveCar(ctx, owner.scope.UserID, owner.scope.CarID); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.ShareDossier(ctx); !errors.Is(err, ErrNotFound) {
		t.Fatalf("archived: %v", err)
	}
	migrationExec(t, db, "UPDATE cars SET archived_at = NULL WHERE id = ?", owner.scope.CarID)
	for _, key := range []string{token, fresh, "", strings.Repeat("x", 43)} {
		if _, err := db.Dossier(ctx, key, domain.Today()); !errors.Is(err, ErrNotFound) {
			t.Fatalf("inactive link %q: %v", key, err)
		}
	}
}

func TestDossierTechnicalHistory(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	ctx := t.Context()
	car := provisionTestCar(t, db, 1001)
	provisionTestCar(t, db, 1002)
	token, err := car.ShareDossier(ctx)
	if err != nil {
		t.Fatal(err)
	}
	migrationExec(t, db, `
        UPDATE cars SET name = 'BMW А 123 ВС 77', spec = 'wba12345678901234',
            plate = 'А123ВС77', vin = 'WBA12345678901234', odometer_km = 40000 WHERE id = 1;

        INSERT INTO expenses (id,car_id,entry_date,category,amount_kopecks,comment,source,created_at,updated_at) VALUES
            (1,1,'2025-01-01','service',991234,'private note','qr','2025-01-31','2025-01-31'),
            (2,1,'2025-01-01','service',991234,'private note','manual','2025-01-31','2025-01-31'),
            (3,1,'2025-01-01','fuel',991234,'private fuel','qr','2025-01-31','2025-01-31'),
            (4,1,'2025-01-01','service',991234,'private note','photo','2025-01-31','2025-01-31');

        INSERT INTO service_logs (id,car_id,kind,title,done_date,expense_id,created_at,updated_at,comment) VALUES
            (1,1,'service','Фильтр а123вс77 за 8 000 ₽','2025-01-01',1,'2025-01-31T10:00:00Z','2025-03-05','private details'),
            (2,1,'repair','Колодки','2024-12-31',2,'2025-01-31','2025-01-31',''),
            (3,1,'service','private linked fuel','2025-01-01',3,'2025-01-01','2025-01-01',''),
            (4,1,'document','private document','2025-01-01',NULL,'2025-01-01','2025-01-01',''),
            (5,2,'service','private other car','2025-01-01',NULL,'2025-01-01','2025-01-01',''),
            (6,1,'repair','Подвеска','2024-03-01',NULL,'2024-03-01','2024-03-01',''),
            (7,1,'service','Щётки','2024-02-01',NULL,'2024-02-02','2024-02-02',''),
            (8,1,'service','Масло','2024-01-01',NULL,'2024-01-02','2024-01-02','');

        INSERT INTO attachments (id,car_id,expense_id,service_log_id,file_path,original_name,content_type,size_bytes,created_at) VALUES
            (1,1,2,NULL,'private/1','private-order.pdf','application/pdf',30,'2025-01-31'),
            (2,1,NULL,2,'private/2','private-photo.jpg','image/jpeg',30,'2025-01-31'),
            (3,1,4,NULL,'private/3','private-order.jpg','image/jpeg',30,'2025-01-31'),
            (4,1,NULL,7,'private/4','private-photo.jpg','image/jpeg',30,'2025-01-31');
        INSERT INTO telegram_intake_batches(car_id,chat_id,expense_id,attachment_id,service_log_ids,created_at)
            VALUES (1,1001,4,3,'[6]','2025-01-31');

        INSERT INTO installed_parts(car_id,id,service_log_id,zone,name,name_key,sku,amount_kopecks,purchase_url,manufacturer)
            VALUES (1,'private uuid',1,'engine','Фильтр','фильтр','SKU-123',991234,'https://private','private brand');
        INSERT INTO odometer_readings(car_id,odometer_km,recorded_date,source,expense_id,created_at) VALUES
            (1,35000,'2024-12-31','manual',NULL,'2025-01-31'),
            (1,40000,'2025-01-01','expense',3,'2025-01-31'),
            (2,234567,'2025-01-01','manual',NULL,'2025-01-01');
        INSERT INTO warranties(car_id,id,service_log_id,expense_id,title,start_date,months,start_km,distance_km) VALUES
            (1,'1',1,NULL,'Фильтр','2025-01-01',12,35000,10000),
            (1,'2',2,NULL,'private expired km','2025-01-01',12,35000,5000),
            (1,'3',NULL,3,'private fuel','2025-01-01',12,NULL,NULL),
            (1,'4',2,NULL,'private expired date','2024-01-01',12,NULL,NULL),
            (1,'5',3,NULL,'private wash','2025-01-01',12,NULL,NULL);
        UPDATE tire_sets SET model = 'Nord', size = '205/55 R16', storage_location = 'private address'
        WHERE car_id = 1 AND season = 'winter';
        INSERT INTO tire_changeovers(car_id,season,date,odometer_km) VALUES (1,'winter','2024-12-31',35000);
    `)
	d, err := db.Dossier(ctx, token, "2025-03-10")
	if err != nil {
		t.Fatal(err)
	}
	projection := fmt.Sprintf("%+v", d)
	for _, forbidden := range []string{"private", "991234", "234567", "WBA12345678901234", "А123ВС77", "А 123 ВС 77", "8 000"} {
		if strings.Contains(strings.ToUpper(projection), strings.ToUpper(forbidden)) {
			t.Fatalf("found %q in public profile: %s", forbidden, projection)
		}
	}
	if d.MaskedVIN != "WBA••••••••••1234" || d.LiveCount != 5 || d.LiveSince != "2024-01-02" || d.LiveUntil != "2025-01-31" ||
		len(d.Readings) != 2 || d.Readings[0].Archived || !d.Readings[1].Archived ||
		len(d.Works) != 5 || d.Works[0].Archived || !d.Works[1].Archived || d.Works[0].CreatedDate != "2025-01-31" {
		t.Fatalf("history: %s", projection)
	}
	if d.AttachmentCount != 2 || d.ReceiptCount != 2 || len(d.Works[0].Parts) != 1 || d.Works[0].Parts[0].SKU != "SKU-123" {
		t.Fatalf("counts and parts: %s", projection)
	}
	for i, want := range []string{"qr", "attachment", "receipt", "attachment", "none"} {
		if d.Works[i].Evidence != want {
			t.Fatalf("evidence: %s", projection)
		}
	}
	if len(d.Warranties) != 1 || d.Warranties[0].EndDate != "2026-01-01" || d.Warranties[0].EndKm == nil ||
		*d.Warranties[0].EndKm != 45000 || len(d.TireSets) != 1 || !d.TireSets[0].Installed || d.TireSets[0].Model != "Nord" {
		t.Fatalf("warranties & tires: %s", projection)
	}
	private, err := car.ServiceBook(ctx)
	if err != nil || len(private.Works) != 6 || private.Works[1].Evidence != "qr" || len(private.Works[1].Parts) != 1 ||
		private.Works[1].Parts[0].Manufacturer != "private brand" || private.Works[1].Comment != "private details" || !private.Readings[1].Archived {
		t.Fatalf("owner view: %+v %v", private, err)
	}
	migrationExec(t, db, "DELETE FROM attachments WHERE car_id = 1")
	d, err = db.Dossier(ctx, token, "2025-03-10")
	if err != nil || d.AttachmentCount != 0 || d.ReceiptCount != 1 {
		t.Fatalf("stale attachment evidence: %+v %v", d, err)
	}
}

func TestDossierChronology(t *testing.T) {
	t.Parallel()
	for _, tt := range []struct {
		stamp, event string
		archived     bool
	}{
		{"2024-03-01", "2024-01-31", false},
		{"2024-03-01", "2024-01-30", true},
		{"2024-03-01", "2024-03-02", true},
		{"2025-01-01", "2025-01-01", true},
		{"", "2024-01-30", true},
	} {
		if _, archived := chronology(tt.stamp, tt.event, "2024-12-31"); archived != tt.archived {
			t.Errorf("chronology(%q,%q) archived=%v", tt.stamp, tt.event, archived)
		}
	}
}

func TestDossierLabelRedaction(t *testing.T) {
	t.Parallel()
	redact := redactCarIdentifiers("WBA12345678901234", "А123ВС77")
	if got := redact("BMW A 123 BС-77 wba12345678901234 за 9 000\u00a0₽"); got != "BMW … … за …" {
		t.Fatalf("redacted label = %q", got)
	}
	if got := redactCarIdentifiers("", "1")("A1"); got != "A…" {
		t.Fatalf("short identifier expanded label: %q", got)
	}
	if got := redact("BMW owner@example.com +7 (999) 123-45-67 8 800 555-35-35"); got != "BMW … … …" {
		t.Fatalf("PII redaction = %q", got)
	}
}

func TestDossierExcludesPrivateServiceSources(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	ctx := t.Context()
	car := provisionTestCar(t, db, 1001)
	token, err := car.ShareDossier(ctx)
	if err != nil {
		t.Fatal(err)
	}
	migrationExec(t, db, `
		INSERT INTO expenses(id,car_id,entry_date,category,amount_kopecks,source,created_at,updated_at) VALUES
		    (1,1,'2025-01-01','wash',123,'qr','2025-01-01','2025-01-01'),
		    (2,1,'2025-01-01','parking',456,'qr','2025-01-01','2025-01-01'),
		    (3,1,'2025-01-01','other',789,'photo','2025-01-01','2025-01-01');
		INSERT INTO service_logs(id,car_id,kind,title,done_date,expense_id,idempotency_scope,created_at,updated_at) VALUES
		    (1,1,'service','Мойка','2025-01-01',1,NULL,'2025-01-01','2025-01-01'),
		    (2,1,'service','Парковка','2025-01-01',2,NULL,'2025-01-01','2025-01-01'),
		    (3,1,'service','Из сообщения','2025-01-01',NULL,NULL,'2025-01-01','2025-01-01'),
		    (4,1,'service','Мойка по абонементу','2025-01-01',NULL,'pilot','2025-01-01','2025-01-01');
		INSERT INTO telegram_intake_batches(car_id,chat_id,expense_id,service_log_ids,created_at)
		    VALUES (1,1001,3,'[3]','2025-01-01');
		INSERT INTO warranties(car_id,id,service_log_id,title,start_date,months)
		    SELECT car_id,id,id,title,done_date,12 FROM service_logs;
	`)
	d, err := db.Dossier(ctx, token, "2025-03-01")
	if err != nil || len(d.Works) != 0 || d.LiveCount != 0 || d.AttachmentCount != 0 || d.ReceiptCount != 0 || len(d.Warranties) != 0 {
		t.Fatalf("private activity included: %+v %v", d, err)
	}
}

func TestDossierCountsOneReceiptPerOrder(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 1001)
	token, err := car.ShareDossier(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	migrationExec(t, db, `
		INSERT INTO expenses(id,car_id,entry_date,category,amount_kopecks,source,created_at,updated_at) VALUES
		    (1,1,'2025-01-01','service',123,'qr','2025-01-01','2025-01-01'),
		    (2,1,'2025-01-01','service',456,'qr','2025-01-01','2025-01-01'),
		    (3,1,'2025-01-01','service',789,'photo','2025-01-01','2025-01-01'),
		    (4,1,'2025-01-01','service',808,'photo','2025-01-01','2025-01-01'),
		    (5,1,'2025-01-01','service',101,'qr','2025-01-01','2025-01-01');
		INSERT INTO service_logs(id,car_id,kind,title,done_date,created_at,updated_at) VALUES
		    (1,1,'repair','Колодки','2025-01-01','2025-01-01','2025-01-01'),
		    (2,1,'repair','Диски','2025-01-01','2025-01-01','2025-01-01');
		INSERT INTO telegram_intake_batches(car_id,chat_id,expense_id,service_log_ids,additional_expense_ids,created_at)
		    VALUES (1,1001,1,'[1,2]','[2]','2025-01-01');
	`)
	migrationExec(t, db, `INSERT INTO receipt_expense_batches(car_id,request_key,request_digest,expense_ids)
		    VALUES (1,'private',?,'[3,4]');`, make([]byte, 32))
	d, err := db.Dossier(t.Context(), token, "2025-02-01")
	if err != nil || d.ReceiptCount != 3 || len(d.Works) != 2 || d.Works[0].Evidence != "qr" || d.Works[1].Evidence != "qr" {
		t.Fatalf("shared order, split receipt and standalone QR: %+v %v", d, err)
	}
}
