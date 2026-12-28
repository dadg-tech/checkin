package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

func TestAnnualWrappedHTTPReportShareAndPublicCard(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	owner := devLogin(t, garage.handler)
	carID := int64(listCars(t, garage.handler, owner)[0].ID)
	ctx := t.Context()
	if _, err := garage.db.DB.ExecContext(ctx, "UPDATE cars SET name = 'Секретное имя', plate = 'А123МТ116', vin = 'WBA5V71000A123456', currency = 'RUB' WHERE id = ?", carID); err != nil {
		t.Fatal(err)
	}
	if _, err := garage.db.DB.ExecContext(ctx, "INSERT INTO expenses (car_id, entry_date, category, amount_kopecks, liters_ml, comment, created_at, updated_at) VALUES (?1, '2026-01-10', 'fuel', 300000, 40000, 'Лукойл, секретная заметка', '', ''), (?1, '2026-03-10', 'service', 400000, NULL, 'личный комментарий', '', ''), (?1, '2025-04-10', 'service', 800000, NULL, '', '', '')", carID); err != nil {
		t.Fatal(err)
	}
	if _, err := garage.db.DB.ExecContext(ctx, "INSERT INTO odometer_readings (car_id, odometer_km, recorded_date, source, created_at) VALUES (?1, 10000, '2026-01-01', 'manual', ''), (?1, 20000, '2026-12-31', 'manual', '')", carID); err != nil {
		t.Fatal(err)
	}
	if _, err := garage.db.DB.ExecContext(ctx, "INSERT INTO service_logs (car_id, kind, title, done_date, amount_kopecks, comment, created_at, updated_at) VALUES (?1, 'repair', 'Замена радиатора', '2026-05-01', 450000, 'секретная заметка', '', '')", carID); err != nil {
		t.Fatal(err)
	}
	carBase := carPath(domain.CarID(carID))

	full := response[domain.AnnualWrappedReport](t, request(garage.handler, "GET", carBase+"/wrapped/2026", "", owner), http.StatusOK)
	if full.Year != 2026 || full.Shareable || !full.IncludeAmounts || full.TotalKopecks == nil || *full.TotalKopecks != 700000 ||
		full.DistanceKm == nil || *full.DistanceKm != 10000 || full.TopFuelBrand != "Лукойл" || full.BiggestRepair == nil ||
		full.BiggestRepair.Title != "Замена радиатора" || full.YearOverYear == nil || !full.YearOverYear.Available {
		t.Fatalf("full report = %+v", full)
	}
	requireStatus(t, request(garage.handler, "GET", carBase+"/wrapped/abc", "", owner), http.StatusBadRequest)
	requireStatus(t, request(garage.handler, "GET", carBase+"/wrapped/1999", "", owner), http.StatusBadRequest)

	share := response[struct {
		Token          string                     `json:"token"`
		Path           string                     `json:"path"`
		IncludeAmounts bool                       `json:"includeAmounts"`
		Card           domain.AnnualWrappedReport `json:"card"`
	}](t, request(garage.handler, "POST", carBase+"/wrapped/2026/share", "", owner), http.StatusOK)
	if share.Token == "" || share.Path != "/api/v1/wrapped/"+share.Token || share.IncludeAmounts ||
		!share.Card.Shareable || share.Card.IncludeAmounts || share.Card.TotalKopecks != nil || share.Card.CostPerKmKopecks != nil ||
		share.Card.TopFuelBrand != "" || share.Card.TopFuelStation != "" || !share.Card.FuelBrandRedacted ||
		share.Card.BiggestRepair == nil || share.Card.BiggestRepair.Title != "" || share.Card.BiggestRepair.AmountKopecks != nil {
		t.Fatalf("share = %+v", share)
	}
	var hash string
	if err := garage.db.DB.QueryRowContext(ctx, "SELECT share_token_hash FROM annual_wrapped_snapshots WHERE car_id = ? AND year = 2026", carID).Scan(&hash); err != nil {
		t.Fatal(err)
	}
	if hash == "" || hash == share.Token || strings.Contains(hash, share.Token) {
		t.Fatalf("share token stored insecurely: %q", hash)
	}
	public := response[domain.AnnualWrappedReport](t, request(garage.handler, "GET", "/api/v1/wrapped/"+share.Token, "", nil), http.StatusOK)
	if public.Year != 2026 || !public.Shareable || public.IncludeAmounts || public.TotalKopecks != nil || public.DistanceKm == nil || *public.DistanceKm != 10000 {
		t.Fatalf("public card = %+v", public)
	}
	raw, _ := json.Marshal(public)
	for _, secret := range []string{"Секретное имя", "А123МТ116", "WBA5V71000A123456", "Лукойл", "секретная заметка", "личный комментарий", "Замена радиатора", "700000"} {
		if strings.Contains(string(raw), secret) {
			t.Fatalf("public card leaked %q: %s", secret, raw)
		}
	}
	requireStatus(t, request(garage.handler, "GET", "/api/v1/wrapped/not-a-real-token-value-123456", "", nil), http.StatusNotFound)

	// Editor cannot create or replace a share link.
	editor := loginAs(t, garage.handler, 991122)
	grantCarEditor(t, garage, domain.CarID(carID), ownerID, 991122)
	requireStatus(t, request(garage.handler, "POST", carBase+"/wrapped/2026/share", "", editor), http.StatusForbidden)

	// Explicit amount opt-in keeps identifying labels out and rotates the token.
	reShare := response[struct {
		Token          string                     `json:"token"`
		IncludeAmounts bool                       `json:"includeAmounts"`
		Card           domain.AnnualWrappedReport `json:"card"`
	}](t, request(garage.handler, "POST", carBase+"/wrapped/2026/share", `{"includeAmounts":true}`, owner), http.StatusOK)
	if reShare.Token == share.Token || !reShare.IncludeAmounts || reShare.Card.TotalKopecks == nil || *reShare.Card.TotalKopecks != 700000 ||
		reShare.Card.TopFuelBrand != "" || reShare.Card.BiggestRepair.Title != "" {
		t.Fatalf("reShare = %+v", reShare)
	}
	requireStatus(t, request(garage.handler, "GET", "/api/v1/wrapped/"+share.Token, "", nil), http.StatusNotFound)
	withAmounts := response[domain.AnnualWrappedReport](t, request(garage.handler, "GET", "/api/v1/wrapped/"+reShare.Token, "", nil), http.StatusOK)
	raw, _ = json.Marshal(withAmounts)
	for _, secret := range []string{"Секретное имя", "А123МТ116", "WBA5V71000A123456", "Лукойл", "секретная заметка", "личный комментарий", "Замена радиатора"} {
		if strings.Contains(string(raw), secret) {
			t.Fatalf("public amounts card leaked %q: %s", secret, raw)
		}
	}
	if withAmounts.TotalKopecks == nil || *withAmounts.TotalKopecks != 700000 {
		t.Fatalf("public amounts card = %+v", withAmounts)
	}
	requireStatus(t, request(garage.handler, "GET", carBase+"/wrapped/2026", "", nil), http.StatusUnauthorized)
	requireStatus(t, request(garage.handler, "GET", fmt.Sprintf("/api/v1/cars/%d/wrapped/2026", carID+999), "", owner), http.StatusNotFound)

	// Archiving the car immediately revokes the public card.
	requireStatus(t, request(garage.handler, "POST", carBase+"/archive", "", owner), http.StatusNoContent)
	requireStatus(t, request(garage.handler, "GET", "/api/v1/wrapped/"+reShare.Token, "", nil), http.StatusNotFound)
	var left int
	if err := garage.db.DB.QueryRowContext(ctx, "SELECT COUNT(*) FROM annual_wrapped_snapshots WHERE car_id = ?", carID).Scan(&left); err != nil {
		t.Fatal(err)
	}
	if left != 0 {
		t.Fatalf("archived car snapshots left = %d", left)
	}
}
