package httpapi_test

import (
	"fmt"
	"net/http"
	"reflect"
	"testing"
)

func TestMonthlyOverviewMatchesJournal(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner := loginAs(t, api, 303)
	car := fmt.Sprintf("%s/%d", carsPath, listCars(t, api, owner)[0].ID)
	const month = "2026-12"

	type snapshot struct {
		Recent []testExpense `json:"recentExpenses"`
		Count  int64         `json:"entryCount"`
	}
	get := func(period string) snapshot {
		t.Helper()
		return response[snapshot](t, request(api, "GET", car+"/summary?month="+month+period, "", owner), http.StatusOK)
	}
	if got := get(""); got.Recent == nil || len(got.Recent) != 0 {
		t.Fatalf("empty month should include an empty array, got %+v", got)
	}

	for _, date := range []string{"2026-12-02", "2026-12-04", "2026-12-10", "2026-12-04", "2026-12-08", "2027-01-01", "2026-12-02"} {
		body := fmt.Sprintf(`{"date":%q,"category":"parking","amountKopecks":10000}`, date)
		requireStatus(t, request(api, "POST", car+"/expenses", body, owner), http.StatusCreated)
	}
	fuel := response[testExpense](t, request(api, "POST", car+"/expenses", fuelExpense, owner), http.StatusCreated)
	requireStatus(t, multipartRequest(t, api, car+"/attachments", owner, "file", "fuel.pdf",
		[]byte("%PDF-1.4\nreceipt\n"), map[string]string{"expenseId": fmt.Sprint(fuel.ID)}), http.StatusCreated)
	other := loginAs(t, api, 404)
	path := fmt.Sprintf("%s/%d", carsPath, listCars(t, api, other)[0].ID)
	requireStatus(t, request(api, "POST", path+"/expenses", fuelExpense, other), http.StatusCreated)

	journal := response[expensesList](t, request(api, "GET", car+"/expenses?month="+month, "", owner), http.StatusOK)
	summary := get("&period=month")
	if len(journal.Items) != 7 || summary.Count != 7 || !reflect.DeepEqual(summary.Recent, journal.Items[:5]) {
		t.Fatalf("monthly overview %+v does not match the journal %+v", summary, journal)
	}
	first := summary.Recent[0]
	if first.ID != fuel.ID || first.AttachmentCount != 1 || first.Liters == nil || *first.Liters != 48.5 {
		t.Fatalf("unexpected first expense: %+v", first)
	}
	for _, period := range []string{"year", "all"} {
		if got := get("&period=" + period); got.Recent != nil {
			t.Fatalf("%s should not include recent expenses, got %+v", period, got)
		}
	}
}
