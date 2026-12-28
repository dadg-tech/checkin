package httpapi_test

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"checkin/server/internal/ai"
	"checkin/server/internal/domain"
)

type handoffConfirmResponse struct {
	Handoff    domain.Handoff     `json:"handoff"`
	ServiceLog *domain.ServiceLog `json:"serviceLog"`
	Expense    *domain.Expense    `json:"expense"`
	Replayed   bool               `json:"replayed"`
}

func TestWorkshopHandoffHTTPFlow(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), devConfig(), "")
	api := f.handler
	owner, other := loginAs(t, api, 701), loginAs(t, api, 702)
	carID := listCars(t, api, owner)[0].ID
	path := carPath(carID) + "/handoffs"
	createBody := `{"workshopName":"PitStop","consentScope":["vehicle_model_hint","symptoms"],
		"vehicleModelHint":"BMW G20","vin":"WBA5V71000A123456","plate":"A123BC","symptoms":["oil leak"],
		"privateNotes":"do not export","historicalPriceKopecks":990000}`
	createdW := request(api, "POST", path, createBody, owner)
	handoff := response[domain.Handoff](t, createdW, http.StatusCreated)
	if handoff.Status != domain.HandoffRequested || handoff.ConsentScope.VIN != "" || handoff.ConsentScope.Plate != "" ||
		handoff.ConsentScope.ModelHint != "BMW G20" || len(handoff.ConsentScope.Symptoms) != 1 {
		t.Fatalf("unexpected handoff: %+v", handoff)
	}
	for _, secret := range []string{"WBA5V71000A123456", "A123BC", "do not export", "990000"} {
		if strings.Contains(createdW.Body.String(), secret) {
			t.Fatalf("response leaked %q: %s", secret, createdW.Body.String())
		}
	}
	requireStatus(t, request(api, "GET", path, "", other), http.StatusNotFound)
	requireErrorCode(t, request(api, "POST", path, `{"workshopName":"Other"}`, other), 404, "not_found", "")
	list := response[struct{ Items []domain.Handoff }](t, request(api, "GET", path, "", owner), http.StatusOK)
	if len(list.Items) != 1 || list.Items[0].ID != handoff.ID {
		t.Fatalf("handoff list: %+v", list)
	}
	grantCarEditor(t, f, carID, 701, 703)
	editor := loginAs(t, api, 703)
	requireStatus(t, request(api, "GET", path, "", editor), http.StatusOK)
	requireErrorCode(t, request(api, "POST", path+fmt.Sprintf("/%d/revoke", handoff.ID), "", editor), 403, "forbidden", "")

	estimateBody := `{"lines":[
		{"lineId":"labor","kind":"labor","title":"Engine oil & filter service","amountKopecks":300000},
		{"lineId":"parts","kind":"parts","title":"Oil and filter","amountKopecks":800000}]}`
	handoff = response[domain.Handoff](t, request(api, "POST", path+fmt.Sprintf("/%d/estimate", handoff.ID), estimateBody, owner), http.StatusOK)
	if handoff.Status != domain.HandoffEstimated || handoff.EstimateTotalKopecks != 1100000 {
		t.Fatalf("estimate: %+v", handoff)
	}
	approvePath := path + fmt.Sprintf("/%d/approve", handoff.ID)
	partialApprove := fmt.Sprintf(`{"decisions":{"labor":"approved"},"expectedDigest":%q}`, handoff.EstimateDigest)
	requireErrorCode(t, request(api, "POST", approvePath, partialApprove, owner), 400, "validation_error", "decisions")
	approveBody := fmt.Sprintf(`{"decisions":{"labor":"approved","parts":"approved"},"expectedDigest":%q}`, handoff.EstimateDigest)
	handoff = response[domain.Handoff](t, request(api, "POST", approvePath, approveBody, owner), http.StatusOK)
	if handoff.Status != domain.HandoffApproved || handoff.ApprovedTotalKopecks != 1100000 {
		t.Fatalf("approval: %+v", handoff)
	}

	invoiceBody := `{"invoiceRef":"KZN-42","lines":[
		{"lineId":"labor","kind":"labor","title":"Engine oil & filter service","amountKopecks":350000},
		{"lineId":"parts","kind":"parts","title":"Replacement oil and filter","amountKopecks":800000},
		{"lineId":"extra","kind":"parts","title":"Drain plug crush washer","amountKopecks":165000}]}`
	handoff = response[domain.Handoff](t, request(api, "POST", path+fmt.Sprintf("/%d/invoice", handoff.ID), invoiceBody, owner), http.StatusOK)
	if handoff.Status != domain.HandoffInvoiced || handoff.InvoiceTotalKopecks != 1315000 ||
		strings.Join(handoff.UnapprovedLineIDs, ",") != "labor,parts,extra" || handoff.InvoiceDigest == "" {
		t.Fatalf("invoice: %+v", handoff)
	}
	confirmPath := path + fmt.Sprintf("/%d/confirm", handoff.ID)
	requireErrorCode(t, request(api, "POST", confirmPath, `{}`, owner, "Idempotency-Key", "confirm-1"), 409, "reapproval_required", "acceptUnapprovedLineIds")
	confirmBody := fmt.Sprintf(`{"acceptUnapprovedLineIds":["labor","parts","extra"],"expectedInvoiceDigest":%q}`, handoff.InvoiceDigest)
	confirmed := response[handoffConfirmResponse](t, request(api, "POST", confirmPath, confirmBody, owner, "Idempotency-Key", "confirm-1"), http.StatusCreated)
	if confirmed.Replayed || confirmed.Handoff.Status != domain.HandoffConfirmed || confirmed.Expense == nil || confirmed.ServiceLog == nil ||
		confirmed.Expense.Amount != 1315000 || confirmed.ServiceLog.ExpenseID == nil || *confirmed.ServiceLog.ExpenseID != confirmed.Expense.ID ||
		confirmed.Handoff.ServiceLogID == nil || *confirmed.Handoff.ServiceLogID != confirmed.ServiceLog.ID ||
		confirmed.Handoff.ExpenseID == nil || *confirmed.Handoff.ExpenseID != confirmed.Expense.ID {
		t.Fatalf("confirmation: %+v", confirmed)
	}
	replay := response[handoffConfirmResponse](t, request(api, "POST", confirmPath,
		`{}`, owner, "Idempotency-Key", "confirm-1"), http.StatusOK)
	if !replay.Replayed || replay.ServiceLog == nil || replay.ServiceLog.ID != confirmed.ServiceLog.ID || replay.Expense == nil || replay.Expense.ID != confirmed.Expense.ID {
		t.Fatalf("replay: %+v", replay)
	}
	requireErrorCode(t, request(api, "POST", confirmPath, `{}`, owner, "Idempotency-Key", "confirm-2"), 409, "order_already_confirmed", "")

	logs := response[struct{ Items []domain.ServiceLog }](t, request(api, "GET", carPath(carID)+"/service-logs", "", owner), http.StatusOK)
	expenses := response[struct{ Items []domain.Expense }](t, request(api, "GET", carPath(carID)+"/expenses/export/all", "", owner), http.StatusOK)
	if len(logs.Items) != 1 || len(expenses.Items) != 1 || logs.Items[0].ID != confirmed.ServiceLog.ID ||
		expenses.Items[0].ID != confirmed.Expense.ID || expenses.Items[0].Category != domain.Service {
		t.Fatalf("history/expenses after replay: logs=%+v expenses=%+v", logs.Items, expenses.Items)
	}
	requireStatus(t, request(api, "DELETE", carPath(carID)+fmt.Sprintf("/service-logs/%d", confirmed.ServiceLog.ID), "", owner), http.StatusNoContent)
	replayDeleted := response[handoffConfirmResponse](t, request(api, "POST", confirmPath,
		`{}`, owner, "Idempotency-Key", "confirm-1"), http.StatusOK)
	if !replayDeleted.Replayed || replayDeleted.ServiceLog != nil || replayDeleted.Handoff.ServiceLogID != nil || replayDeleted.Expense == nil || replayDeleted.Expense.ID != confirmed.Expense.ID {
		t.Fatalf("replay after deleted log: %+v", replayDeleted)
	}

	revokePath := path + fmt.Sprintf("/%d/revoke", handoff.ID)
	requireErrorCode(t, request(api, "POST", revokePath, "", owner), 409, "handoff_conflict", "")
}

func TestWorkshopHandoffRevokedConsentBlocksConfirmAndOptIn(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), devConfig(), "")
	api := f.handler
	owner := loginAs(t, api, 711)
	carID := listCars(t, api, owner)[0].ID
	path := carPath(carID) + "/handoffs"
	handoff := response[domain.Handoff](t, request(api, "POST", path,
		`{"workshopName":"PitStop","consentScope":["vin","plate"],"vin":"WBA5V71000A123456","plate":"A123BC"}`, owner), http.StatusCreated)
	if handoff.ConsentScope.VIN != "WBA5V71000A123456" || handoff.ConsentScope.Plate != "A123BC" {
		t.Fatalf("opt-in VIN/plate missing: %+v", handoff)
	}
	lines := `{"lines":[{"lineId":"a","kind":"labor","title":"Work","amountKopecks":100000}]}`
	handoff = response[domain.Handoff](t, request(api, "POST", path+fmt.Sprintf("/%d/estimate", handoff.ID), lines, owner), http.StatusOK)
	approveBody := fmt.Sprintf(`{"decisions":{"a":"approved"},"expectedDigest":%q}`, handoff.EstimateDigest)
	handoff = response[domain.Handoff](t, request(api, "POST", path+fmt.Sprintf("/%d/approve", handoff.ID), approveBody, owner), http.StatusOK)
	_ = handoff
	handoff = response[domain.Handoff](t, request(api, "POST", path+fmt.Sprintf("/%d/invoice", handoff.ID),
		`{"invoiceRef":"INV-R","lines":[{"lineId":"a","kind":"labor","title":"Work","amountKopecks":100000}]}`, owner), http.StatusOK)
	handoff = response[domain.Handoff](t, request(api, "POST", path+fmt.Sprintf("/%d/revoke", handoff.ID), "", owner), http.StatusOK)
	if handoff.Status != domain.HandoffRevoked {
		t.Fatalf("revoke: %+v", handoff)
	}
	requireErrorCode(t, request(api, "POST", path+fmt.Sprintf("/%d/confirm", handoff.ID), `{}`, owner, "Idempotency-Key", "revoked-key"), 409, "consent_revoked", "")
}

func TestWorkshopHandoffHTTPRejectsStaleInvoiceDigest(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), devConfig(), "")
	api := f.handler
	owner := loginAs(t, api, 712)
	carID := listCars(t, api, owner)[0].ID
	path := carPath(carID) + "/handoffs"
	handoff := response[domain.Handoff](t, request(api, "POST", path, `{"workshopName":"PitStop"}`, owner), http.StatusCreated)
	line200 := `{"lines":[{"lineId":"line-1","kind":"labor","title":"Work","amountKopecks":200}]}`
	handoff = response[domain.Handoff](t, request(api, "POST", path+fmt.Sprintf("/%d/estimate", handoff.ID), line200, owner), http.StatusOK)
	approveBody := fmt.Sprintf(`{"decisions":{"line-1":"approved"},"expectedDigest":%q}`, handoff.EstimateDigest)
	handoff = response[domain.Handoff](t, request(api, "POST", path+fmt.Sprintf("/%d/approve", handoff.ID), approveBody, owner), http.StatusOK)
	invoice200 := `{"invoiceRef":"INV-200","lines":[{"lineId":"line-1","kind":"labor","title":"Work","amountKopecks":200}]}`
	handoff = response[domain.Handoff](t, request(api, "POST", path+fmt.Sprintf("/%d/invoice", handoff.ID), invoice200, owner), http.StatusOK)
	reviewedDigest := handoff.InvoiceDigest
	invoice900 := `{"invoiceRef":"INV-200","lines":[{"lineId":"line-1","kind":"labor","title":"Work","amountKopecks":900}]}`
	handoff = response[domain.Handoff](t, request(api, "POST", path+fmt.Sprintf("/%d/invoice", handoff.ID), invoice900, owner), http.StatusOK)
	if handoff.InvoiceDigest == "" || handoff.InvoiceDigest == reviewedDigest {
		t.Fatalf("digest did not change: %+v", handoff)
	}
	confirmPath := path + fmt.Sprintf("/%d/confirm", handoff.ID)
	staleBody := fmt.Sprintf(`{"acceptUnapprovedLineIds":["line-1"],"expectedInvoiceDigest":%q}`, reviewedDigest)
	requireErrorCode(t, request(api, "POST", confirmPath, staleBody, owner, "Idempotency-Key", "stale-key"), 409, "invoice_changed", "expectedInvoiceDigest")
	logs := response[struct{ Items []domain.ServiceLog }](t, request(api, "GET", carPath(carID)+"/service-logs", "", owner), http.StatusOK)
	if len(logs.Items) != 0 {
		t.Fatalf("stale confirmation created logs: %+v", logs.Items)
	}
}

func TestWorkshopHandoffHTTPRejectsStaleApprovalDigest(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), devConfig(), "")
	api := f.handler
	owner := loginAs(t, api, 713)
	carID := listCars(t, api, owner)[0].ID
	path := carPath(carID) + "/handoffs"
	handoff := response[domain.Handoff](t, request(api, "POST", path, `{"workshopName":"PitStop"}`, owner), http.StatusCreated)
	line200 := `{"lines":[{"lineId":"line-1","kind":"labor","title":"Work","amountKopecks":200}]}`
	handoff = response[domain.Handoff](t, request(api, "POST", path+fmt.Sprintf("/%d/estimate", handoff.ID), line200, owner), http.StatusOK)
	reviewedDigest := handoff.EstimateDigest
	if reviewedDigest == "" {
		t.Fatal("estimate digest missing")
	}
	line900 := `{"lines":[{"lineId":"line-1","kind":"labor","title":"Replacement work","amountKopecks":900}]}`
	handoff = response[domain.Handoff](t, request(api, "POST", path+fmt.Sprintf("/%d/estimate", handoff.ID), line900, owner), http.StatusOK)
	if handoff.EstimateDigest == reviewedDigest {
		t.Fatal("estimate digest did not change after replacing line")
	}
	approvePath := path + fmt.Sprintf("/%d/approve", handoff.ID)
	staleBody := fmt.Sprintf(`{"decisions":{"line-1":"approved"},"expectedDigest":%q}`, reviewedDigest)
	requireErrorCode(t, request(api, "POST", approvePath, staleBody, owner), 409, "snapshot_changed", "expectedDigest")
	freshBody := fmt.Sprintf(`{"decisions":{"line-1":"approved"},"expectedDigest":%q}`, handoff.EstimateDigest)
	handoff = response[domain.Handoff](t, request(api, "POST", approvePath, freshBody, owner), http.StatusOK)
	if handoff.Status != domain.HandoffApproved || len(handoff.ApprovedLines) != 1 || handoff.ApprovedLines[0].AmountKopecks != 900 {
		t.Fatalf("fresh approval: %+v", handoff)
	}
}

func TestEstimateAuditIncludesDeterministicDuplicateAndMarkupFlags(t *testing.T) {
	t.Parallel()
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		readDocumentAIProviderRequest(t, r)
		writeDocumentAIResult(w, `{"summary":"Проверьте повтор.","duplicates":[],"priceAndScopeFlags":[],"questionsForMaster":["Почему повтор?","Что входит в цену?","Есть ли гарантия?"]}`)
	}))
	defer provider.Close()
	f := openOpenAIGarage(t, assistantSettings(provider.URL))
	api := f.handler
	owner := loginAs(t, api, 721)
	requireClubAccount(t, f, 721)
	carID := listCars(t, api, owner)[0].ID
	log := response[struct{ Log domain.ServiceLog }](t, request(api, "POST", carPath(carID)+"/service-logs",
		fmt.Sprintf(`{"kind":"service","title":"Замена масла","doneDate":%q,"odometerKm":90000}`, domain.Today()), owner), http.StatusCreated)
	if log.Log.ID == 0 {
		t.Fatal("service log not created")
	}
	result := response[struct {
		ai.EstimateAuditResult
		MarkupFlags   []domain.EstimateMarkupFlag `json:"markupFlags"`
		DuplicateWork []domain.DuplicateWorkFlag  `json:"duplicateWork"`
	}](t, request(api, "POST", carPath(carID)+"/estimates/audit",
		`{"consent":true,"estimateText":"Замена масла 8500\nРасходные материалы 5000"}`, owner), http.StatusOK)
	if len(result.DuplicateWork) != 1 || result.DuplicateWork[0].Code != "duplicate_recent_work" || result.DuplicateWork[0].Line != 1 {
		t.Fatalf("duplicate work: %+v", result.DuplicateWork)
	}
	foundMarkup := false
	for _, flag := range result.MarkupFlags {
		if flag.Line == 2 && flag.Code == "unitemized_consumables" {
			foundMarkup = true
		}
	}
	if !foundMarkup {
		t.Fatalf("markup flags: %+v", result.MarkupFlags)
	}
	if result.Summary == "" || len(result.QuestionsForMaster) != 3 {
		t.Fatalf("existing fields missing: %+v", result)
	}
}
