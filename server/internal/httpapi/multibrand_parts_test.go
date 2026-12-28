package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"sync"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/httpapi"
)

func TestMaintenanceTemplatesAndVINEndpoints(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	requireStatus(t, request(api, "GET", "/api/v1/maintenance-templates", "", nil), http.StatusUnauthorized)
	requireStatus(t, request(api, "GET", "/api/v1/vin/decode?vin=JH4KA7561PC008269", "", nil), http.StatusUnauthorized)
	owner := loginAs(t, api, 801)

	all := response[httpapi.MaintenanceTemplatesResponse](t, request(api, "GET", "/api/v1/maintenance-templates", "", owner), http.StatusOK)
	if len(all.Makes) < 15 || len(all.Catalogs) != len(all.Makes) || all.Make != "" {
		t.Fatalf("all templates = %+v", all)
	}
	foundBMW := false
	for _, catalog := range all.Catalogs {
		if catalog.Make == "BMW" {
			foundBMW = true
			if len(catalog.Templates) < 5 || catalog.Templates[0].NormalIntervalKm <= 0 || catalog.Templates[0].SevereIntervalKm <= 0 {
				t.Fatalf("BMW templates = %+v", catalog)
			}
		}
	}
	if !foundBMW {
		t.Fatal("BMW missing from catalog")
	}
	filtered := response[httpapi.MaintenanceTemplatesResponse](t, request(api, "GET", "/api/v1/maintenance-templates?make=vw", "", owner), http.StatusOK)
	if filtered.Make != "Volkswagen" || len(filtered.Catalogs) != 1 || len(filtered.Templates) != len(filtered.Catalogs[0].Templates) || filtered.Templates[0].Title == "" {
		t.Fatalf("filtered templates = %+v", filtered)
	}
	requireErrorCode(t, request(api, "GET", "/api/v1/maintenance-templates?make=Unknown", "", owner), http.StatusBadRequest, "validation_error", "make")

	decoded := response[domain.VINDecode](t, request(api, "GET", "/api/v1/vin/decode?vin=%20jh4ka7561pc008269%20", "", owner), http.StatusOK)
	if decoded.VIN != "JH4KA7561PC008269" || decoded.WMI != "JH4" || decoded.Make != "Acura" ||
		decoded.Country != "Japan" || decoded.ModelYear != 1993 || decoded.CheckDigit != "1" || !decoded.CheckDigitValid {
		t.Fatalf("vin decode = %+v", decoded)
	}
	european := response[domain.VINDecode](t, request(api, "GET", "/api/v1/vin/decode?vin=WVWZZZ1JZXW000001", "", owner), http.StatusOK)
	if european.Make != "Volkswagen" || european.ModelYear != 2029 || european.CheckDigit != "Z" || european.CheckDigitValid {
		t.Fatalf("european vin decode = %+v", european)
	}
	badCheck := response[domain.VINDecode](t, request(api, "GET", "/api/v1/vin/decode?vin=JH4KA7561PC008260", "", owner), http.StatusOK)
	if badCheck.CheckDigitValid || badCheck.ModelYear != 2023 {
		t.Fatalf("bad check digit decode = %+v", badCheck)
	}
	requireErrorCode(t, request(api, "GET", "/api/v1/vin/decode", "", owner), http.StatusBadRequest, "validation_error", "vin")
}

type applyTemplateResult struct {
	Make    string                   `json:"make"`
	Severe  bool                     `json:"severe"`
	Created []domain.MaintenanceItem `json:"created"`
	Skipped []string                 `json:"skipped"`
}

func TestApplyMaintenanceTemplateIdempotentAndSevere(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner, other := loginAs(t, api, 811), loginAs(t, api, 812)
	car := carPath(listCars(t, api, owner)[0].ID)
	path := car + "/maintenance/apply-template"
	requireStatus(t, request(api, "POST", path, `{"make":"BMW"}`, nil), http.StatusUnauthorized)
	requireErrorCode(t, request(api, "POST", path, `{"make":"Unknown"}`, owner), http.StatusBadRequest, "validation_error", "make")
	requireErrorCode(t, request(api, "POST", path, `{"make":"BMW","service":"race"}`, owner), http.StatusBadRequest, "validation_error", "service")

	first := response[applyTemplateResult](t, request(api, "POST", path, `{"make":"bmw"}`, owner), http.StatusOK)
	if first.Make != "BMW" || first.Severe || len(first.Created) < 5 || len(first.Skipped) != 0 ||
		first.Created[0].Title != "Замена моторного масла и фильтра" || first.Created[0].IntervalMonths == nil ||
		*first.Created[0].IntervalMonths != 12 || *first.Created[0].IntervalKm != 15000 {
		t.Fatalf("first apply = %+v", first)
	}
	repeat := response[applyTemplateResult](t, request(api, "POST", path, `{"make":"BMW","service":"normal"}`, owner), http.StatusOK)
	if len(repeat.Created) != 0 || len(repeat.Skipped) != len(first.Created) {
		t.Fatalf("repeat apply = %+v", repeat)
	}
	overview := response[domain.MaintenanceOverview](t, request(api, "GET", car+"/maintenance", "", owner), http.StatusOK)
	if len(overview.Items) != len(first.Created) {
		t.Fatalf("maintenance after repeat = %+v", overview.Items)
	}

	secondCar := carPath(listCars(t, api, other)[0].ID)
	severe := response[applyTemplateResult](t, request(api, "POST", secondCar+"/maintenance/apply-template", `{"make":"BMW","severe":true}`, other), http.StatusOK)
	if !severe.Severe || len(severe.Created) < 5 || severe.Created[0].IntervalMonths == nil ||
		*severe.Created[0].IntervalMonths != 6 || *severe.Created[0].IntervalKm != 7500 {
		t.Fatalf("severe apply = %+v", severe)
	}
	// A pre-existing item with the same title is skipped rather than duplicated.
	dupOwner := loginAs(t, api, 813)
	car2 := carPath(listCars(t, api, dupOwner)[0].ID)
	requireStatus(t, request(api, "POST", car2+"/maintenance", `{"kind":"service","title":"  замена салонного фильтра ","intervalMonths":12}`, dupOwner), http.StatusCreated)
	partial := response[applyTemplateResult](t, request(api, "POST", car2+"/maintenance/apply-template", `{"make":"BMW"}`, dupOwner), http.StatusOK)
	if len(partial.Skipped) != 1 || partial.Skipped[0] != "Замена салонного фильтра" || len(partial.Created) != len(first.Created)-1 {
		t.Fatalf("partial apply = %+v", partial)
	}
}

func TestPartsQuotesCrossRefsCompareAndAuth(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	owner, other, editor := loginAs(t, api, 821), loginAs(t, api, 822), loginAs(t, api, 823)
	carID := listCars(t, api, owner)[0].ID
	car := carPath(carID)
	foreign := carPath(listCars(t, api, other)[0].ID)
	grantCarEditor(t, garage, carID, 821, 823)

	quotesPath := car + "/parts/quotes"
	refsPath := car + "/parts/cross-refs"
	comparePath := car + "/parts/compare"

	requireStatus(t, request(api, "GET", quotesPath, "", nil), http.StatusUnauthorized)
	requireStatus(t, request(api, "GET", quotesPath, "", other), http.StatusNotFound)
	requireStatus(t, request(api, "GET", foreign+"/parts/quotes", "", owner), http.StatusNotFound)

	empty := response[itemsResponse[domain.PartPriceQuote]](t, request(api, "GET", quotesPath, "", owner), http.StatusOK)
	if empty.Items == nil || len(empty.Items) != 0 {
		t.Fatalf("initial quotes = %+v", empty)
	}
	// Plan candidate reference validation.
	requireStatus(t, request(api, "PUT", car+"/parts-plan/12345678-1234-4321-8123-123456789abc",
		`{"zone":"brakes","name":"Колодки","sku":"34116850568","manufacturer":"BMW"}`, owner), http.StatusNoContent)
	const oemBody = `{"partPlanId":"12345678-1234-4321-8123-123456789abc","oemNumber":" 34116850568 ","brand":"BMW","partNumber":"34116850568","kind":"oem","seller":"Дилер","priceKopecks":900000,"url":"https://shop.example/oem","quotedOn":"2026-12-20"}`
	oem := response[domain.PartPriceQuote](t, request(api, "POST", quotesPath, oemBody, owner), http.StatusCreated)
	if oem.ID == 0 || oem.PartPlanID == nil || oem.OEMNumber != "34116850568" || oem.Currency != "RUB" || oem.Kind != domain.PartQuoteOEM {
		t.Fatalf("created oem quote = %+v", oem)
	}
	aftermarket := response[domain.PartPriceQuote](t, request(api, "POST", quotesPath,
		`{"oemNumber":"34116850568","brand":"Brembo","partNumber":"P 06 039","kind":"aftermarket","seller":"Exist","priceKopecks":600000,"quotedOn":"2026-12-21"}`, owner), http.StatusCreated)
	if aftermarket.Currency != "RUB" || aftermarket.Kind != domain.PartQuoteAftermarket {
		t.Fatalf("created aftermarket quote = %+v", aftermarket)
	}
	for _, tc := range []struct {
		body, field string
	}{
		{`{"oemNumber":"34116850568","partNumber":"X","kind":"oem","priceKopecks":100,"currency":"USD"}`, "currency"},
		{`{"oemNumber":"34116850568","partNumber":"X","kind":"brand","priceKopecks":100}`, "kind"},
		{`{"oemNumber":"","partNumber":"X","kind":"oem","priceKopecks":100}`, "oemNumber"},
		{`{"oemNumber":"A","partNumber":"X","kind":"oem","priceKopecks":0}`, "priceKopecks"},
		{`{"oemNumber":"A","partNumber":"X","kind":"oem","priceKopecks":100,"url":"http://shop.example"}`, "url"},
		{`{"partPlanId":"99999999-1234-4321-8123-123456789abc","oemNumber":"A","partNumber":"X","kind":"oem","priceKopecks":100}`, "partPlanId"},
	} {
		requireErrorCode(t, request(api, "POST", quotesPath, tc.body, owner), http.StatusBadRequest, "validation_error", tc.field)
	}
	listed := response[itemsResponse[domain.PartPriceQuote]](t, request(api, "GET", quotesPath, "", owner), http.StatusOK)
	if len(listed.Items) != 2 || listed.Items[0].ID != aftermarket.ID {
		t.Fatalf("quotes list = %+v", listed.Items)
	}
	comparison := response[domain.PartQuoteComparison](t, request(api, "GET", comparePath+"?oem=34116850568", "", owner), http.StatusOK)
	if comparison.OEMNumber != "34116850568" || comparison.Currency != "RUB" || comparison.BestOEM == nil || comparison.BestOEM.ID != oem.ID ||
		comparison.BestAftermarket == nil || comparison.BestAftermarket.ID != aftermarket.ID ||
		comparison.SavingsMinor == nil || *comparison.SavingsMinor != 300000 {
		t.Fatalf("comparison = %+v", comparison)
	}
	requireErrorCode(t, request(api, "GET", comparePath, "", owner), http.StatusBadRequest, "validation_error", "oem")

	ref := response[domain.PartCrossRef](t, request(api, "POST", refsPath,
		`{"oemNumber":"34116850568","analogBrand":" Brembo ","analogNumber":" p 06 039 ","note":"аналог"}`, owner), http.StatusCreated)
	if ref.ID == 0 || ref.OEMNumber != "34116850568" || ref.AnalogBrand != "Brembo" || ref.AnalogNumber != "P 06 039" || ref.Note != "аналог" {
		t.Fatalf("cross ref = %+v", ref)
	}
	requireErrorCode(t, request(api, "POST", refsPath,
		`{"oemNumber":"34116850568","analogBrand":"Brembo","analogNumber":"P 06 039"}`, owner), http.StatusBadRequest, "validation_error", "analogNumber")
	requireErrorCode(t, request(api, "POST", refsPath,
		`{"oemNumber":"","analogBrand":"Brembo","analogNumber":"P 06 039"}`, owner), http.StatusBadRequest, "validation_error", "oemNumber")
	refs := response[itemsResponse[domain.PartCrossRef]](t, request(api, "GET", refsPath, "", owner), http.StatusOK)
	if len(refs.Items) != 1 || refs.Items[0].ID != ref.ID {
		t.Fatalf("cross refs list = %+v", refs.Items)
	}

	// Family editor can read but cannot mutate quotes or cross refs.
	requireStatus(t, request(api, "GET", quotesPath, "", editor), http.StatusOK)
	requireStatus(t, request(api, "GET", refsPath, "", editor), http.StatusOK)
	requireStatus(t, request(api, "GET", comparePath+"?oem=34116850568", "", editor), http.StatusOK)
	requireStatus(t, request(api, "POST", quotesPath, oemBody, editor), http.StatusForbidden)
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d", quotesPath, oem.ID), "", editor), http.StatusForbidden)
	requireStatus(t, request(api, "POST", refsPath, `{"oemNumber":"X","analogBrand":"B","analogNumber":"N"}`, editor), http.StatusForbidden)
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d", refsPath, ref.ID), "", editor), http.StatusForbidden)

	// Another account cannot delete records of this car.
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d", quotesPath, oem.ID), "", other), http.StatusNotFound)
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d", refsPath, ref.ID), "", other), http.StatusNotFound)
	requireStatus(t, request(api, "DELETE", quotesPath+"/bad", "", owner), http.StatusBadRequest)
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d", quotesPath, oem.ID), "", owner), http.StatusNoContent)
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d", quotesPath, oem.ID), "", owner), http.StatusNotFound)
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s?id=%d", quotesPath, aftermarket.ID), "", owner), http.StatusNoContent)
	requireStatus(t, request(api, "DELETE", refsPath, fmt.Sprintf(`{"id":%d}`, ref.ID), owner), http.StatusNoContent)
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d", refsPath, ref.ID), "", owner), http.StatusNotFound)

	// Archived car rejects new writes but keeps reads.
	if _, err := garage.db.DB.ExecContext(t.Context(), "UPDATE cars SET archived_at = '2026-12-01' WHERE id = ?", carID); err != nil {
		t.Fatal(err)
	}
	requireStatus(t, request(api, "POST", quotesPath,
		`{"oemNumber":"A","partNumber":"X","kind":"oem","priceKopecks":100}`, owner), http.StatusNotFound)
	requireStatus(t, request(api, "POST", refsPath,
		`{"oemNumber":"A","analogBrand":"B","analogNumber":"N"}`, owner), http.StatusNotFound)
	requireStatus(t, request(api, "GET", quotesPath, "", owner), http.StatusOK)
}

func TestApplyMaintenanceTemplateConcurrent(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner := loginAs(t, api, 814)
	car := carPath(listCars(t, api, owner)[0].ID)
	path := car + "/maintenance/apply-template"
	catalog, ok := domain.MaintenanceTemplateCatalogForMake("BMW")
	if !ok {
		t.Fatal("BMW catalog missing")
	}
	const workers = 6
	start := make(chan struct{})
	errs := make(chan string, workers)
	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			w := request(api, "POST", path, `{"make":"BMW"}`, owner)
			if w.Code != http.StatusOK {
				errs <- fmt.Sprintf("status %d: %s", w.Code, w.Body.String())
				return
			}
			var result applyTemplateResult
			if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
				errs <- err.Error()
				return
			}
			if len(result.Created)+len(result.Skipped) != len(catalog.Templates) {
				errs <- fmt.Sprintf("created=%d skipped=%d, want total %d", len(result.Created), len(result.Skipped), len(catalog.Templates))
			}
		}()
	}
	close(start)
	wg.Wait()
	close(errs)
	for msg := range errs {
		t.Fatal(msg)
	}
	overview := response[domain.MaintenanceOverview](t, request(api, "GET", car+"/maintenance", "", owner), http.StatusOK)
	if len(overview.Items) != len(catalog.Templates) {
		t.Fatalf("maintenance after concurrent apply = %d items, want %d", len(overview.Items), len(catalog.Templates))
	}
	seen := make(map[string]bool, len(overview.Items))
	for _, item := range overview.Items {
		if seen[item.Title] {
			t.Fatalf("duplicate maintenance title %q", item.Title)
		}
		seen[item.Title] = true
	}
}
