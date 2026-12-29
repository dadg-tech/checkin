package httpapi_test

import (
	"fmt"
	"net/http"
	"strings"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func transferOfferExec(t *testing.T, db *store.Store, query string, args ...any) {
	t.Helper()
	if _, err := db.DB.ExecContext(t.Context(), query, args...); err != nil {
		t.Fatal(err)
	}
}

func transferOfferQueryInt(t *testing.T, db *store.Store, query string, args ...any) int {
	t.Helper()
	var n int
	if err := db.DB.QueryRowContext(t.Context(), query, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

type createdOfferResponse struct {
	ID                     int64  `json:"id"`
	Token                  string `json:"token"`
	Status                 string `json:"status"`
	IncludeServiceHistory  bool   `json:"includeServiceHistory"`
	IncludeMaintenancePlan bool   `json:"includeMaintenancePlan"`
	IncludeParts           bool   `json:"includeParts"`
	IncludeWarranties      bool   `json:"includeWarranties"`
	IncludeAmounts         bool   `json:"includeAmounts"`
	IncludeNotes           bool   `json:"includeNotes"`
	CreatedAt              string `json:"createdAt"`
	ExpiresAt              string `json:"expiresAt"`
}

type offerPreviewResponse struct {
	Car struct {
		Name       string `json:"name"`
		Spec       string `json:"spec"`
		OdometerKm int64  `json:"odometerKm"`
		MaskedVIN  string `json:"maskedVin"`
	} `json:"car"`
	Scope struct {
		IncludeServiceHistory  bool `json:"includeServiceHistory"`
		IncludeMaintenancePlan bool `json:"includeMaintenancePlan"`
		IncludeParts           bool `json:"includeParts"`
		IncludeWarranties      bool `json:"includeWarranties"`
		IncludeAmounts         bool `json:"includeAmounts"`
		IncludeNotes           bool `json:"includeNotes"`
	} `json:"scope"`
	Status             string                   `json:"status"`
	ExpiresAt          string                   `json:"expiresAt"`
	TransparencyIndex  domain.TransparencyIndex `json:"transparencyIndex"`
	TotalAmountKopecks *int64                   `json:"totalAmountKopecks"`
}

func offerToken(token string) string { return fmt.Sprintf(`{"token":%q}`, token) }

func TestTransferOfferHTTPRejectsArbitraryOFDKey(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), devConfig(), "")
	api := f.handler
	owner := loginAs(t, api, 110)
	ownerCar := listCars(t, api, owner)[0]
	car := carPath(ownerCar.ID)
	transferOfferExec(t, f.db, `
		UPDATE cars SET name='BMW X3', spec='G01', odometer_km=21000, onboarding_state=NULL WHERE id = ?`, ownerCar.ID)
	transferOfferExec(t, f.db, `
		INSERT INTO expenses (id,car_id,entry_date,category,amount_kopecks,comment,source,ofd_fiscal_key,created_at,updated_at)
		VALUES (10,?,'2024-04-10','service',120000,'private','qr','fiscal-1','2024-05-01','2024-05-01')`, ownerCar.ID)
	transferOfferExec(t, f.db, `
		INSERT INTO service_logs (id,car_id,kind,title,done_date,odometer_km,amount_kopecks,comment,expense_id,created_at,updated_at)
		VALUES (31,?,'service','Замена масла','2024-04-10',21000,120000,'private',10,'2024-05-01','2024-05-01')`, ownerCar.ID)
	transferOfferExec(t, f.db, `
		INSERT INTO odometer_readings (car_id,odometer_km,recorded_date,source,expense_id,created_at)
		VALUES (?,21000,'2024-04-10','expense',10,'2024-05-01')`, ownerCar.ID)
	created := response[createdOfferResponse](t, request(api, "POST", car+"/transfer-offers", "", owner), http.StatusCreated)
	preview := response[offerPreviewResponse](t, request(api, "POST", "/api/v1/transfer-offers/preview", offerToken(created.Token), nil), 200)
	if preview.TransparencyIndex.Total != 2 || preview.TransparencyIndex.Breakdown.VerifiedOFD != 0 ||
		preview.TransparencyIndex.Breakdown.SelfReported != 2 || preview.TransparencyIndex.Score != 35 {
		t.Fatalf("arbitrary OFD key transparency = %+v", preview.TransparencyIndex)
	}
	if _, err := f.db.DB.ExecContext(t.Context(), `UPDATE expenses SET ofd_fiscal_key = '9960440300123456:12345:987654321' WHERE id = 10`); err != nil {
		t.Fatal(err)
	}
	preview = response[offerPreviewResponse](t, request(api, "POST", "/api/v1/transfer-offers/preview", offerToken(created.Token), nil), 200)
	if preview.TransparencyIndex.Total != 2 || preview.TransparencyIndex.Breakdown.VerifiedOFD != 2 ||
		preview.TransparencyIndex.Breakdown.SelfReported != 0 || preview.TransparencyIndex.Score != 100 {
		t.Fatalf("valid OFD key transparency = %+v", preview.TransparencyIndex)
	}
}

func TestTransferOfferHTTPFlow(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), devConfig(), "")
	api := f.handler
	owner := loginAs(t, api, 100)
	buyer := loginAs(t, api, 101)
	stranger := loginAs(t, api, 104)
	editor := loginAs(t, api, 103)
	ownerCar := listCars(t, api, owner)[0]
	car := carPath(ownerCar.ID)
	grantCarEditor(t, f, ownerCar.ID, 100, 103)

	transferOfferExec(t, f.db, `
		UPDATE cars SET name='BMW X3 А123ВС77 buyer@example.com', spec='G01 +7 999 123-45-67', vin='1HGCM82650A000000',
			plate='А123ВС77', odometer_km=24000, photo_path='private.jpg', onboarding_state=NULL WHERE id = ?`, ownerCar.ID)
	transferOfferExec(t, f.db, `
		INSERT INTO expenses (id,car_id,entry_date,category,amount_kopecks,comment,source,ofd_fiscal_key,created_at,updated_at)
		VALUES (10,?,'2024-04-10','service',120000,'private-expense-note','qr','9960440300123456:12345:987654321','2024-05-01','2024-05-01')`, ownerCar.ID)
	transferOfferExec(t, f.db, `
		INSERT INTO service_logs (id,car_id,kind,title,done_date,odometer_km,amount_kopecks,comment,expense_id,created_at,updated_at)
		VALUES (31,?,'service','Замена масла 1HGCM82650A000000','2024-04-10',21000,120000,'private-service-note',10,'2024-05-01','2024-05-01')`, ownerCar.ID)
	transferOfferExec(t, f.db, `
		INSERT INTO attachments (car_id,service_log_id,file_path,original_name,content_type,size_bytes,created_at)
		VALUES (?,31,'private-file.pdf','private-file.pdf','application/pdf',100,'2024-05-01')`, ownerCar.ID)
	transferOfferExec(t, f.db, `
		INSERT INTO odometer_readings (car_id,odometer_km,recorded_date,source,expense_id,created_at)
		VALUES (?,24000,'2024-07-20','manual',NULL,'2024-07-20')`, ownerCar.ID)
	passport := response[struct {
		TransparencyIndex domain.TransparencyIndex `json:"transparencyIndex"`
	}](t, request(api, "GET", car+"/passport", "", owner), 200)
	if passport.TransparencyIndex.Total != 2 || passport.TransparencyIndex.Breakdown.VerifiedOFD != 1 ||
		passport.TransparencyIndex.Breakdown.SelfReported != 1 || passport.TransparencyIndex.Score != 68 {
		t.Fatalf("passport transparency = %+v", passport.TransparencyIndex)
	}
	sharePath := response[bookLinkResponse](t, request(api, "POST", car+"/service-book/share", "", owner), 200).Path
	shareToken := strings.TrimPrefix(sharePath, "/v/#")
	dossier := request(api, "GET", "/api/v1/dossier", "", nil, "X-Dossier-Token", shareToken)
	requireStatus(t, dossier, 200)
	dossierHTML := dossier.Body.String()
	if !strings.Contains(dossierHTML, "Индекс прозрачности") || !strings.Contains(dossierHTML, "подтверждено: чек ОФД") ||
		strings.Contains(dossierHTML, "private") || strings.Contains(dossierHTML, "120000") {
		t.Fatal("public dossier missing transparency metadata or leaked private data")
	}

	for _, op := range []struct{ method, path string }{
		{"POST", car + "/transfer-offers"}, {"GET", car + "/transfer-offers"},
	} {
		requireStatus(t, request(api, op.method, op.path, "", editor), http.StatusForbidden)
		requireStatus(t, request(api, op.method, op.path, "", stranger), http.StatusNotFound)
	}
	created := response[createdOfferResponse](t, request(api, "POST", car+"/transfer-offers", "", owner), http.StatusCreated)
	if len(created.Token) != 43 || created.Status != "active" || !created.IncludeServiceHistory ||
		created.IncludeMaintenancePlan || created.IncludeParts || created.IncludeWarranties ||
		created.IncludeAmounts || created.IncludeNotes || created.CreatedAt == "" || created.ExpiresAt == "" {
		t.Fatalf("created offer = %+v", created)
	}
	list := request(api, "GET", car+"/transfer-offers", "", owner)
	requireStatus(t, list, 200)
	if body := list.Body.String(); strings.Contains(body, created.Token) || strings.Contains(body, `"token"`) {
		t.Fatalf("offer list leaked token: %s", body)
	}
	requireStatus(t, request(api, "GET", car+"/transfer-offers", "", editor), http.StatusForbidden)
	revoked := response[createdOfferResponse](t, request(api, "POST", car+"/transfer-offers", "", owner), http.StatusCreated)
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/transfer-offers/%d", car, revoked.ID), "", editor), http.StatusForbidden)
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/transfer-offers/%d", car, revoked.ID), "", stranger), http.StatusNotFound)
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/transfer-offers/%d", car, revoked.ID), "", owner), http.StatusNoContent)
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/transfer-offers/%d", car, revoked.ID), "", owner), http.StatusNotFound)
	requireStatus(t, request(api, "POST", "/api/v1/transfer-offers/preview", offerToken(revoked.Token), nil), http.StatusNotFound)
	detailed := response[createdOfferResponse](t, request(api, "POST", car+"/transfer-offers",
		`{"includeMaintenancePlan":true,"includeParts":true,"includeWarranties":true,"includeAmounts":true,"includeNotes":true}`, owner), http.StatusCreated)
	if !detailed.IncludeServiceHistory || !detailed.IncludeMaintenancePlan || !detailed.IncludeParts ||
		!detailed.IncludeWarranties || !detailed.IncludeAmounts || !detailed.IncludeNotes {
		t.Fatalf("detailed flags = %+v", detailed)
	}
	previewResp := request(api, "POST", "/api/v1/transfer-offers/preview", offerToken(created.Token), nil)
	requireStatus(t, previewResp, 200)
	if !strings.Contains(previewResp.Header().Get("Cache-Control"), "no-store") ||
		!strings.Contains(previewResp.Header().Get("Referrer-Policy"), "no-referrer") {
		t.Fatal("public preview missing privacy headers")
	}
	preview := response[offerPreviewResponse](t, previewResp, 200)
	if !strings.Contains(preview.Car.Name, "BMW X3") || strings.Contains(preview.Car.Name, "123") ||
		strings.Contains(preview.Car.Name, "buyer@example.com") || strings.Contains(preview.Car.Spec, "+7") ||
		preview.Car.MaskedVIN != "1HG••••••••••0000" || preview.Car.OdometerKm != 24000 ||
		!preview.Scope.IncludeServiceHistory || preview.Scope.IncludeAmounts ||
		preview.TotalAmountKopecks != nil || preview.TransparencyIndex.Total != 2 ||
		preview.TransparencyIndex.Score != 68 || preview.Status != "active" {
		t.Fatalf("preview = %+v", preview)
	}
	previewBody := previewResp.Body.String()
	for _, private := range []string{"private", "120000", "1HGCM82650A000000", "А123ВС77", "buyer@example.com", "+7 999 123-45-67"} {
		if strings.Contains(previewBody, private) {
			t.Fatalf("preview leaked %q: %s", private, previewBody)
		}
	}
	detailedPreview := response[offerPreviewResponse](t, request(api, "POST", "/api/v1/transfer-offers/preview", offerToken(detailed.Token), nil), 200)
	if detailedPreview.TotalAmountKopecks == nil || *detailedPreview.TotalAmountKopecks != 120000 ||
		!detailedPreview.Scope.IncludeAmounts || !detailedPreview.Scope.IncludeNotes {
		t.Fatalf("detailed preview = %+v", detailedPreview)
	}

	const acceptPath = "/api/v1/transfer-offers/accept"
	acceptBody := offerToken(created.Token)
	requireStatus(t, request(api, "POST", acceptPath, acceptBody, nil), http.StatusUnauthorized)
	requireErrorCode(t, request(api, "POST", acceptPath, acceptBody, owner), http.StatusForbidden, "own_transfer", "")
	planOnly := response[createdOfferResponse](t, request(api, "POST", car+"/transfer-offers",
		`{"includeServiceHistory":false,"includeMaintenancePlan":true,"includeAmounts":true}`, owner), http.StatusCreated)
	if got := response[offerPreviewResponse](t, request(api, "POST", "/api/v1/transfer-offers/preview", offerToken(planOnly.Token), nil), 200); got.TotalAmountKopecks != nil {
		t.Fatalf("plan-only preview exposed work total %d", *got.TotalAmountKopecks)
	}
	accepted := response[struct {
		Car domain.CarOption `json:"car"`
	}](t, request(api, "POST", acceptPath, acceptBody, buyer), http.StatusCreated)
	if accepted.Car.ID == 0 || accepted.Car.AccessRole != "owner" || !accepted.Car.WritesAllowed ||
		strings.Contains(accepted.Car.Name, "123") {
		t.Fatalf("accepted car = %+v", accepted.Car)
	}
	replay := response[struct {
		Car domain.CarOption `json:"car"`
	}](t, request(api, "POST", acceptPath, acceptBody, buyer), http.StatusCreated)
	if replay.Car.ID != accepted.Car.ID {
		t.Fatalf("replay car = %+v, want %d", replay.Car, accepted.Car.ID)
	}
	if accepted.Car.Currency == "" || accepted.Car.Currency != replay.Car.Currency {
		t.Fatalf("first accept currency = %q, replay currency = %q", accepted.Car.Currency, replay.Car.Currency)
	}
	second := loginAs(t, api, 102)
	requireErrorCode(t, request(api, "POST", acceptPath, acceptBody, second), http.StatusConflict, "transfer_offer_unavailable", "")
	requireStatus(t, request(api, "POST", "/api/v1/transfer-offers/preview", offerToken(created.Token), nil), http.StatusNotFound)
	if n := transferOfferQueryInt(t, f.db, `SELECT COUNT(*) FROM cars WHERE id = ? AND archived_at IS NOT NULL`, ownerCar.ID); n != 1 {
		t.Fatal("seller car was not archived")
	}
	for _, check := range []struct {
		query string
		want  int
	}{
		{`SELECT COUNT(*) FROM service_logs WHERE car_id = ? AND comment = '' AND amount_kopecks IS NULL AND title NOT LIKE '%1HGCM%'`, 1},
		{`SELECT COUNT(*) FROM attachments WHERE car_id = ?`, 0},
		{`SELECT COUNT(*) FROM expenses WHERE car_id = ?`, 0},
		{`SELECT COUNT(*) FROM cars WHERE id = ? AND vin = '' AND plate = '' AND photo_path IS NULL`, 1},
		{`SELECT COUNT(*) FROM car_transfer_offers WHERE id = ? AND status = 'accepted' AND accepted_car_id = ?`, 1},
	} {
		args := []any{accepted.Car.ID}
		if strings.Contains(check.query, "car_transfer_offers") {
			args = []any{created.ID, accepted.Car.ID}
		}
		if got := transferOfferQueryInt(t, f.db, check.query, args...); got != check.want {
			t.Errorf("%s = %d, want %d", check.query, got, check.want)
		}
	}
	if n := transferOfferQueryInt(t, f.db, `SELECT COUNT(*) FROM car_transfer_offers WHERE id = ? AND status = 'revoked'`, detailed.ID); n != 1 {
		t.Fatal("other active offer was not revoked on acceptance")
	}
	list = request(api, "GET", car+"/transfer-offers", "", owner)
	requireStatus(t, list, 200)
	if body := list.Body.String(); !strings.Contains(body, `"status":"accepted"`) || !strings.Contains(body, `"status":"revoked"`) {
		t.Fatalf("offer statuses = %s", body)
	}
	if err := f.db.CheckForeignKeys(t.Context()); err != nil {
		t.Fatal(err)
	}
}
