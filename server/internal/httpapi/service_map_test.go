package httpapi_test

import (
	"bytes"
	"fmt"
	"mime/multipart"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func checkZones(t *testing.T, view store.ServiceMap, target string, id int64, want ...domain.ServiceZone) {
	t.Helper()
	for _, entry := range view.Assignments {
		if entry.Target == target && entry.ID == id {
			if len(want) == 0 || !slices.Equal(entry.Zones, want) {
				t.Fatalf("assignment = %+v, want %v", entry, want)
			}
			return
		}
	}
	if len(want) > 0 {
		t.Fatalf("missing assignment %s/%d %v in %+v", target, id, want, view.Assignments)
	}
}

func TestServiceMapHistoryAndPermissions(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	alice, bob := loginAs(t, api, 101), loginAs(t, api, 202)
	a := fmt.Sprintf("%s/%d", carsPath, listCars(t, api, alice)[0].ID)
	b := fmt.Sprintf("%s/%d", carsPath, listCars(t, api, bob)[0].ID)
	call := func(method, path, body string, headers ...string) *httptest.ResponseRecorder {
		return request(api, method, a+path, body, alice, headers...)
	}
	load := func() store.ServiceMap {
		t.Helper()
		w := call("GET", "/service-map", "")
		if w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("service map must stay private")
		}
		return response[store.ServiceMap](t, w, 200)
	}
	const zones = `{"zones":["brakes","rear"]}`
	for _, path := range []struct{ method, path string }{{"GET", "/service-map"}, {"PUT", "/service-map/log/1"}} {
		requireStatus(t, request(api, path.method, a+path.path, zones, nil), 401)
		requireStatus(t, request(api, path.method, a+path.path, zones, bob), 404)
	}
	requireStatus(t, call("PATCH", "", `{"name":"BMW 530i G30"}`), 200)
	if v := load(); v.Logs == nil || v.Assignments == nil || v.Expenses == nil {
		t.Fatalf("expected empty arrays, got %+v", v)
	}

	const work = `{"kind":"repair","title":"Замена дисков","amountKopecks":10050,"zones":["front","brakes"]}`
	addWork := func() *httptest.ResponseRecorder {
		return call("POST", "/service-logs", work, "Idempotency-Key", "save")
	}
	created := response[stage3Result](t, addWork(), 201)
	logPath := fmt.Sprintf("/service-map/log/%d", created.Log.ID)
	checkZones(t, load(), "log", created.Log.ID, "front", "brakes")
	requireStatus(t, request(api, "PUT", b+logPath, zones, bob), 404)
	requireStatus(t, call("PUT", logPath, zones), 204)
	requireStatus(t, call("PUT", logPath, zones), 204)
	requireStatus(t, addWork(), 200)
	for _, body := range []string{`{}`, `{"zones":null}`, `{"zones":["invalid"]}`, `{"zones":["rear","rear"]}`} {
		requireStatus(t, call("PUT", logPath, body), 400)
	}
	requireStatus(t, call("PUT", "/service-map/car/1", zones), 400)
	requireStatus(t, call("PUT", fmt.Sprintf("/service-map/expense/%d", created.Expense.ID), zones), 404)
	requireStatus(t, call("PATCH", fmt.Sprintf("/expenses/%d", created.Expense.ID), `{"amountKopecks":12005}`), 200)
	doc := response[stage3Result](t, call("POST", "/service-logs", `{"kind":"document","title":"ОСАГО"}`), 201)
	requireStatus(t, call("PUT", fmt.Sprintf("/service-map/log/%d", doc.Log.ID), zones), 404)
	requireStatus(t, call("POST", "/service-logs", `{"kind":"document","title":"ОСАГО","zones":["rear"]}`), 400)
	other := response[domain.Expense](t, call("POST", "/expenses", `{"category":"wash","amountKopecks":5000}`), 201)
	requireStatus(t, call("PUT", fmt.Sprintf("/service-map/expense/%d", other.ID), zones), 404)

	legacy := response[domain.Expense](t, call("POST", "/expenses", `{"category":"service","amountKopecks":50000,"date":"2020-10-03"}`), 201)
	requireStatus(t, call("PUT", fmt.Sprintf("/service-map/expense/%d", legacy.ID), zones), 204)
	view := load()
	if len(view.Logs) != 1 || len(view.Expenses) != 1 || view.Expenses[0].ID != legacy.ID || len(view.Assignments) != 2 {
		t.Fatalf("map history = %+v", view)
	}
	if log := view.Logs[0]; log.Receipt != nil || *log.ExpenseID != created.Expense.ID || *log.Amount != 12005 {
		t.Fatalf("linked payment = %+v", log)
	}
	checkZones(t, view, "log", created.Log.ID, "brakes", "rear")
	checkZones(t, view, "expense", legacy.ID, "brakes", "rear")

	requireStatus(t, request(api, "PATCH", b, `{"name":"Skoda Octavia"}`, bob), 200)
	requireStatus(t, request(api, "POST", b+"/service-logs", `{"kind":"service","title":"Свечи"}`, bob, "Idempotency-Key", "save"), 201)
	otherView := response[store.ServiceMap](t, request(api, "GET", b+"/service-map", "", bob), 200)
	if len(otherView.Assignments) != 0 || len(otherView.Expenses) != 0 || len(otherView.Logs) != 1 || otherView.Logs[0].Title != "Свечи" {
		t.Fatalf("cross-car data = %+v", otherView)
	}
	requireStatus(t, call("PUT", logPath, `{"zones":[]}`), 204)
	checkZones(t, load(), "log", created.Log.ID)
	requireStatus(t, call("DELETE", fmt.Sprintf("/expenses/%d", legacy.ID), ""), 204)
	requireStatus(t, call("DELETE", fmt.Sprintf("/service-logs/%d", created.Log.ID), ""), 204)
	view = load()
	if len(view.Assignments) != 0 || len(view.Logs) != 0 || len(view.Expenses) != 1 || view.Expenses[0].ID != created.Expense.ID {
		t.Fatalf("remaining history after deletion = %+v", view)
	}
}

func TestServiceMapLinkedRecords(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	call := func(method, path, body string, headers ...string) *httptest.ResponseRecorder {
		return request(api, method, "/api/v1/cars/1"+path, body, cookie, headers...)
	}
	load := func() store.ServiceMap {
		t.Helper()
		return response[store.ServiceMap](t, call("GET", "/service-map", ""), 200)
	}
	requireStatus(t, call("POST", "/maintenance", `{"kind":"document","title":"Полис","intervalMonths":12,"zones":["body"]}`), 400)
	requireStatus(t, call("POST", "/issues", `{"title":"Недопустимый узел","zones":["unknown"]}`), 400)
	if items := response[itemsResponse[domain.CarIssue]](t, call("GET", "/issues", ""), 200); len(items.Items) != 0 {
		t.Fatalf("issue survived rejected assignment: %+v", items)
	}
	item := response[domain.MaintenanceItem](t, call("POST", "/maintenance", `{"kind":"service","title":"Масло","intervalMonths":12,"zones":["engine"]}`), 201)
	issue := response[domain.CarIssue](t, call("POST", "/issues", fmt.Sprintf(`{"title":"Стук","maintenanceItemId":%d,"zones":["engine","front"]}`, item.ID)), 201)
	view := load()
	checkZones(t, view, "issue", issue.ID, "engine", "front")
	checkZones(t, view, "maintenance", item.ID, "engine")

	requireStatus(t, call("PUT", fmt.Sprintf("/service-map/maintenance/%d", item.ID), `{"zones":["engine","electrical"]}`), 204)
	done := response[stage3Result](t, call("POST", fmt.Sprintf("/maintenance/%d/complete", item.ID), `{}`), 201)
	fixed := response[stage3Result](t, call("POST", fmt.Sprintf("/issues/%d/resolve", issue.ID), `{}`), 201)
	requireStatus(t, call("PUT", fmt.Sprintf("/service-map/issue/%d", issue.ID), `{"zones":["body"]}`), 404)
	requireStatus(t, call("DELETE", fmt.Sprintf("/maintenance/%d", item.ID), ""), 204)
	view = load()
	checkZones(t, view, "issue", issue.ID)
	checkZones(t, view, "maintenance", item.ID)
	checkZones(t, view, "log", done.Log.ID, "electrical", "engine")
	checkZones(t, view, "log", fixed.Log.ID, "electrical", "engine", "front")

	newIssue := response[domain.CarIssue](t, call("POST", "/issues", `{"title":"Вибрация","zones":["wheels"]}`), 201)
	scheduled := response[stage3Result](t, call("POST", fmt.Sprintf("/issues/%d/resolve", newIssue.ID), `{"intervalMonths":6}`), 201)
	checkZones(t, load(), "maintenance", scheduled.MaintenanceItem.ID, "wheels")

	submit := func(zones ...string) *httptest.ResponseRecorder {
		t.Helper()
		var body bytes.Buffer
		form := multipart.NewWriter(&body)
		if err := form.WriteField("note", "Гул в редукторе"); err != nil {
			t.Fatal(err)
		}
		for _, zone := range zones {
			if err := form.WriteField("zone", zone); err != nil {
				t.Fatal(err)
			}
		}
		if err := form.Close(); err != nil {
			t.Fatal(err)
		}
		return call("POST", "/symptoms", body.String(), "Idempotency-Key", "sound", "Content-Type", form.FormDataContentType())
	}
	requireStatus(t, submit("invalid"), 400)
	symptom := response[domain.Symptom](t, submit("transmission", "rear"), 201)
	checkZones(t, load(), "symptom", symptom.ID, "transmission", "rear")
	requireStatus(t, call("PUT", fmt.Sprintf("/service-map/symptom/%d", symptom.ID), `{"zones":["rear"]}`), 204)
	requireStatus(t, submit("transmission", "rear"), 200)
	checkZones(t, load(), "symptom", symptom.ID, "rear")
	requireStatus(t, call("DELETE", fmt.Sprintf("/symptoms/%d", symptom.ID), ""), 204)
	checkZones(t, load(), "symptom", symptom.ID)
}

func TestServiceMapTelegramOrderWithoutPayment(t *testing.T) {
	t.Parallel()
	for _, deleted := range []string{"attachment", "owning work"} {
		t.Run("delete "+deleted, func(t *testing.T) {
			t.Parallel()
			dir, ctx := t.TempDir(), t.Context()
			garage := openGarage(t, dir, devConfig(), "")
			api := garage.handler
			alice, bob := loginAs(t, api, 101), loginAs(t, api, 202)
			user, err := garage.db.EnsureUserWithDefaultCar(ctx, 101, "")
			if err != nil {
				t.Fatal(err)
			}
			scope, err := garage.db.ActiveCarScope(ctx, user.ID)
			if err != nil {
				t.Fatal(err)
			}
			a := fmt.Sprintf("%s/%d", carsPath, scope.CarID)
			b := fmt.Sprintf("%s/%d", carsPath, listCars(t, api, bob)[0].ID)
			const content = "%PDF-1.5 order"
			path := fmt.Sprintf("users/%d/cars/%d/attachments/order.pdf", user.ID, scope.CarID)
			file := filepath.Join(dir, "uploads", path)
			if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(file, []byte(content), 0600); err != nil {
				t.Fatal(err)
			}
			batch, err := garage.db.ForCar(scope).SaveTelegramIntake(ctx, 101, 51, domain.IntakeData{
				Date: "2026-12-11", IsWorkOrder: true,
				Works: []domain.IntakeWorkItem{{Title: "Замена масла"}, {Title: "Передние тормоза"}, {Title: "Ошибки ЭБУ"}},
			}, &domain.Attachment{FilePath: path, OriginalName: "order.pdf", ContentType: "application/pdf", SizeBytes: int64(len(content))})
			if err != nil {
				t.Fatal(err)
			}
			load := func() store.ServiceMap {
				t.Helper()
				return response[store.ServiceMap](t, request(api, "GET", a+"/service-map", "", alice), 200)
			}
			view := load()
			if len(view.Expenses) != 0 || len(view.Logs) != 3 || view.Logs[0].SharedAttachmentID == nil {
				t.Fatalf("unpriced Telegram work order = %+v", view)
			}
			attachmentID := *view.Logs[0].SharedAttachmentID
			ownerID := batch.ServiceLogs[0].ID
			for _, log := range view.Logs {
				if log.ID == ownerID {
					if log.SharedAttachmentID != nil || log.AttachmentCount != 1 {
						t.Fatalf("expected one direct attachment, got %+v", log)
					}
				} else if log.SharedAttachmentID == nil || *log.SharedAttachmentID != attachmentID || log.AttachmentCount != 0 {
					t.Fatalf("missing shared link: %+v", log)
				}
			}
			attachment := fmt.Sprintf("/attachments/%d", attachmentID)
			w := request(api, "GET", a+attachment+"/file", "", alice)
			requireStatus(t, w, 200)
			if w.Body.String() != content {
				t.Fatal("wrong work order file")
			}
			requireStatus(t, request(api, "GET", b+attachment+"/file", "", bob), 404)
			toDelete := attachment
			if deleted == "owning work" {
				toDelete = fmt.Sprintf("/service-logs/%d", ownerID)
			}
			requireStatus(t, request(api, "DELETE", a+toDelete, "", alice), 204)
			requireStatus(t, request(api, "GET", a+attachment+"/file", "", alice), 404)
			view = load()
			if len(view.Logs) < 2 {
				t.Fatal("unrelated works were deleted")
			}
			for _, log := range view.Logs {
				if log.SharedAttachmentID != nil || log.AttachmentCount != 0 {
					t.Fatalf("dangling work order link on %+v", log)
				}
			}
		})
	}
}

func TestMaintenanceSubsystemSummary(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := loginAs(t, api, 88101)
	carPath := fmt.Sprintf("%s/%d", carsPath, listCars(t, api, cookie)[0].ID)

	empty := response[domain.MaintenanceOverview](t, request(api, "GET", carPath+"/maintenance", "", cookie), 200)
	if empty.Subsystems == nil || len(empty.Subsystems.Items) != len(domain.AllServiceZones) {
		t.Fatalf("expected 8 subsystem items, got %+v", empty.Subsystems)
	}
	if empty.Subsystems.UnassignedCount != 0 {
		t.Fatalf("expected 0 unassigned, got %d", empty.Subsystems.UnassignedCount)
	}
	for _, item := range empty.Subsystems.Items {
		if item.Status != domain.SubsystemNoData || item.RecordCount != 0 {
			t.Fatalf("empty car subsystem %s must be no_data, got %+v", item.Zone, item)
		}
	}

	requireStatus(t, request(api, "POST", carPath+"/odometer", `{"odometerKm":90000}`, cookie), 201)
	requireStatus(t, request(api, "POST", carPath+"/service-logs", `{"kind":"repair","title":"Колодки","doneDate":"2026-01-10","zones":["brakes"]}`, cookie), 201)
	requireStatus(t, request(api, "POST", carPath+"/maintenance", `{"kind":"service","title":"Масло","intervalKm":10000,"lastDoneOdometerKm":80500,"zones":["engine"]}`, cookie), 201)
	requireStatus(t, request(api, "POST", carPath+"/issues", `{"title":"Стук","zones":["front"]}`, cookie), 201)
	requireStatus(t, request(api, "POST", carPath+"/expenses", `{"category":"service","amountKopecks":500000,"date":"2026-01-11","comment":"Без узла"}`, cookie), 201)

	overview := response[domain.MaintenanceOverview](t, request(api, "GET", carPath+"/maintenance", "", cookie), 200)
	if overview.Subsystems == nil {
		t.Fatal("missing subsystems summary")
	}
	if overview.Subsystems.UnassignedCount != 1 {
		t.Fatalf("expected 1 unassigned record, got %d", overview.Subsystems.UnassignedCount)
	}
	byZone := map[domain.ServiceZone]domain.SubsystemSummaryItem{}
	for _, item := range overview.Subsystems.Items {
		byZone[item.Zone] = item
	}
	if byZone["brakes"].Status != domain.SubsystemOK || byZone["brakes"].RecordCount != 1 {
		t.Fatalf("brakes = %+v, want ok/1", byZone["brakes"])
	}
	if byZone["engine"].Status != domain.SubsystemSoon || byZone["engine"].SoonCount != 1 {
		t.Fatalf("engine = %+v, want soon/1", byZone["engine"])
	}
	if byZone["front"].Status != domain.SubsystemUrgent || byZone["front"].UrgentCount != 1 {
		t.Fatalf("front = %+v, want urgent/1", byZone["front"])
	}
	if byZone["wheels"].Status != domain.SubsystemNoData || byZone["wheels"].RecordCount != 0 {
		t.Fatalf("wheels = %+v, want no_data/0", byZone["wheels"])
	}
}
