package httpapi_test

import (
	"bytes"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"checkin/server/internal/domain"
)

type completeAttachment struct {
	domain.Attachment
	FileURL string `json:"fileUrl"`
}

type completeMaintenanceResp struct {
	Item    domain.MaintenanceItem `json:"item"`
	Log     domain.ServiceLog      `json:"log"`
	Expense *testExpense           `json:"expense"`
	Car     testCar                `json:"car"`
}

type multipartFile struct {
	field   string
	name    string
	content []byte
}

func multipartCompleteRequest(
	t *testing.T,
	handler http.Handler,
	path string,
	cookie *http.Cookie,
	fields []struct{ k, v string },
	files []multipartFile,
	headers ...string,
) *httptest.ResponseRecorder {
	t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	for _, f := range fields {
		if err := writer.WriteField(f.k, f.v); err != nil {
			t.Fatal(err)
		}
	}
	for _, f := range files {
		part, err := writer.CreateFormFile(f.field, f.name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := part.Write(f.content); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(http.MethodPost, path, &body)
	r.Header.Set("Content-Type", writer.FormDataContentType())
	if cookie != nil {
		r.AddCookie(cookie)
	}
	for i := 0; i < len(headers); i += 2 {
		r.Header.Set(headers[i], headers[i+1])
	}
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	return w
}

func countAttachmentFiles(t *testing.T, dataDir string) int {
	t.Helper()
	dir := filepath.Join(dataDir, "uploads", "users", "1", "cars", "1", "attachments")
	entries, err := os.ReadDir(dir)
	if os.IsNotExist(err) {
		return 0
	}
	if err != nil {
		t.Fatal(err)
	}
	return len(entries)
}

func TestCompleteMaintenanceMultipartAndReplay(t *testing.T) {
	t.Parallel()
	dataDir := t.TempDir()
	api := openGarage(t, dataDir, devConfig(), "").handler
	cookie := devLogin(t, api)
	call := func(method, path, body string, headers ...string) *httptest.ResponseRecorder {
		return request(api, method, "/api/v1/cars/1"+path, body, cookie, headers...)
	}

	requireStatus(t, call("POST", "/odometer", `{"odometerKm":84000,"recordedDate":"2026-12-01"}`), http.StatusCreated)
	item := response[domain.MaintenanceItem](t, call("POST", "/maintenance", `{
		"kind":"service","title":"ТО-6","intervalMonths":12,"intervalKm":10000,
		"lastDoneDate":"2025-12-01","lastDoneOdometerKm":75000
	}`), http.StatusCreated)

	completePath := fmt.Sprintf("/api/v1/cars/1/maintenance/%d/complete", item.ID)
	payload := `{"doneDate":"2026-12-11","odometerKm":84600,"amountKopecks":1250050,"comment":"Замена масла и фильтров"}`
	pdfBytes := []byte("%PDF-1.4\nwork-order-original-bytes\n")

	createdW := multipartCompleteRequest(
		t, api, completePath, cookie,
		[]struct{ k, v string }{{"payload", payload}},
		[]multipartFile{{field: "file", name: "work-order.pdf", content: pdfBytes}},
		"Idempotency-Key", "to-order-1",
	)
	created := response[completeMaintenanceResp](t, createdW, http.StatusCreated)
	if created.Expense == nil || created.Expense.Amount != 1250050 || created.Expense.Category != domain.Service || created.Expense.AttachmentCount != 0 {
		t.Fatalf("unexpected expense = %+v", created.Expense)
	}
	if created.Log.ExpenseID == nil || *created.Log.ExpenseID != created.Expense.ID ||
		created.Log.MaintenanceItemID == nil || *created.Log.MaintenanceItemID != item.ID ||
		created.Log.AttachmentCount != 1 {
		t.Fatalf("unexpected service log = %+v", created.Log)
	}
	if created.Item.LastDoneDate == nil || *created.Item.LastDoneDate != "2026-12-11" ||
		created.Item.LastDoneOdometerKm == nil || *created.Item.LastDoneOdometerKm != 84600 ||
		created.Item.DueDate == nil || *created.Item.DueDate != "2027-12-11" ||
		created.Item.DueOdometerKm == nil || *created.Item.DueOdometerKm != 94600 ||
		created.Car.OdometerKm != 84600 {
		t.Fatalf("unexpected item/car = %+v / %+v", created.Item, created.Car)
	}

	// Same-key replay with a newly uploaded file must return the original response and clean up the duplicate staged file.
	replayW := multipartCompleteRequest(
		t, api, completePath, cookie,
		[]struct{ k, v string }{{"payload", payload}},
		[]multipartFile{{field: "file", name: "work-order-retry.pdf", content: []byte("%PDF-1.4\nretry-duplicate-bytes\n")}},
		"Idempotency-Key", "to-order-1",
	)
	requireStatus(t, replayW, http.StatusOK)
	if replayW.Body.String() != createdW.Body.String() {
		t.Fatalf("replay body = %s, want %s", replayW.Body.String(), createdW.Body.String())
	}

	// Verify exactly one expense, one work log (attachmentCount=1), one DB attachment, and one file on disk.
	expenses := response[expensesList](t, call("GET", "/expenses", ""), http.StatusOK).Items
	if len(expenses) != 1 || expenses[0].ID != created.Expense.ID {
		t.Fatalf("expenses after replay = %+v", expenses)
	}
	logs := response[itemsResponse[domain.ServiceLog]](t, call("GET", "/service-logs", ""), http.StatusOK).Items
	if len(logs) != 1 || logs[0].ID != created.Log.ID || logs[0].AttachmentCount != 1 {
		t.Fatalf("service logs after replay = %+v", logs)
	}
	atts := response[itemsResponse[completeAttachment]](t, call("GET", fmt.Sprintf("/attachments?serviceLogId=%d", created.Log.ID), ""), http.StatusOK).Items
	if len(atts) != 1 || atts[0].ServiceLogID == nil || *atts[0].ServiceLogID != created.Log.ID ||
		atts[0].ExpenseID != nil || atts[0].ContentType != "application/pdf" ||
		atts[0].OriginalName != "work-order.pdf" ||
		atts[0].FileURL != fmt.Sprintf("/api/v1/cars/1/attachments/%d/file", atts[0].ID) {
		t.Fatalf("attachments after replay = %+v", atts)
	}
	if got := countAttachmentFiles(t, dataDir); got != 1 {
		t.Fatalf("attachment files on disk = %d, want 1", got)
	}
	fileW := request(api, http.MethodGet, atts[0].FileURL, "", cookie)
	requireStatus(t, fileW, http.StatusOK)
	if !bytes.Equal(fileW.Body.Bytes(), pdfBytes) {
		t.Fatalf("streamed PDF bytes mismatch: got %q, want %q", fileW.Body.String(), string(pdfBytes))
	}

	// Concurrent multipart retries with the same Idempotency-Key create exactly one record and leave no orphan files.
	jpegBytes := attachmentJPEG(t)
	const attempts = 6
	results := make(chan *httptest.ResponseRecorder, attempts)
	var group sync.WaitGroup
	for range attempts {
		group.Go(func() {
			results <- multipartCompleteRequest(
				t, api, completePath, cookie,
				[]struct{ k, v string }{{"payload", `{"doneDate":"2026-12-12","odometerKm":84700,"amountKopecks":300000}`}},
				[]multipartFile{{field: "file", name: "receipt.jpg", content: jpegBytes}},
				"Idempotency-Key", "to-order-concurrent",
			)
		})
	}
	group.Wait()
	close(results)

	var firstConcurrent string
	createdCount := 0
	for w := range results {
		switch w.Code {
		case http.StatusCreated:
			createdCount++
		case http.StatusOK:
		default:
			t.Fatalf("concurrent complete status = %d, body = %s", w.Code, w.Body.String())
		}
		if firstConcurrent == "" {
			firstConcurrent = w.Body.String()
		}
		if w.Body.String() != firstConcurrent {
			t.Fatalf("concurrent replay body mismatch: %s vs %s", w.Body.String(), firstConcurrent)
		}
	}
	if createdCount != 1 {
		t.Fatalf("concurrent created count = %d, want 1", createdCount)
	}
	if got := countAttachmentFiles(t, dataDir); got != 2 {
		t.Fatalf("attachment files on disk after concurrent retries = %d, want 2", got)
	}

	// Multipart without file works and leaves attachmentCount=0.
	noFileW := multipartCompleteRequest(
		t, api, completePath, cookie,
		[]struct{ k, v string }{{"payload", `{"doneDate":"2026-12-13","odometerKm":84800}`}},
		nil,
	)
	noFile := response[completeMaintenanceResp](t, noFileW, http.StatusCreated)
	if noFile.Log.AttachmentCount != 0 || noFile.Expense != nil {
		t.Fatalf("multipart without file = %+v", noFile)
	}
	if got := countAttachmentFiles(t, dataDir); got != 2 {
		t.Fatalf("attachment files after file-less multipart = %d, want 2", got)
	}
}

func TestCompleteMaintenanceMultipartValidationAndCleanup(t *testing.T) {
	t.Parallel()
	dataDir := t.TempDir()
	api := openGarage(t, dataDir, devConfig(), "").handler
	cookie := devLogin(t, api)
	call := func(method, path, body string, headers ...string) *httptest.ResponseRecorder {
		return request(api, method, "/api/v1/cars/1"+path, body, cookie, headers...)
	}

	requireStatus(t, call("POST", "/odometer", `{"odometerKm":84000,"recordedDate":"2026-12-01"}`), http.StatusCreated)
	item := response[domain.MaintenanceItem](t, call("POST", "/maintenance", `{
		"kind":"service","title":"Масло","intervalMonths":12,"intervalKm":10000,
		"lastDoneDate":"2025-12-01","lastDoneOdometerKm":75000
	}`), http.StatusCreated)

	// Seed a standalone service log with an idempotency key to test cross-scope conflict cleanup.
	requireStatus(t, call("POST", "/service-logs", `{"kind":"repair","title":"Лампы","doneDate":"2026-12-10"}`, "Idempotency-Key", "used-elsewhere"), http.StatusCreated)

	completePath := fmt.Sprintf("/api/v1/cars/1/maintenance/%d/complete", item.ID)
	pdfBytes := []byte("%PDF-1.4\nbad-completion-work-order\n")
	validPayload := `{"doneDate":"2026-12-11","odometerKm":84600,"amountKopecks":500000}`

	cases := []struct {
		name       string
		path       string
		fields     []struct{ k, v string }
		files      []multipartFile
		headers    []string
		wantStatus int
		wantCode   string
		wantField  string
	}{
		{
			name:       "invalid amount rolls back and removes staged file",
			path:       completePath,
			fields:     []struct{ k, v string }{{"payload", `{"doneDate":"2026-12-11","amountKopecks":-100}`}},
			files:      []multipartFile{{field: "file", name: "order.pdf", content: pdfBytes}},
			wantStatus: http.StatusBadRequest,
			wantCode:   "validation_error",
			wantField:  "amountKopecks",
		},
		{
			name:       "reschedule odometer overflow rolls back and removes staged file",
			path:       completePath,
			fields:     []struct{ k, v string }{{"payload", `{"doneDate":"2026-12-11","odometerKm":9999999,"amountKopecks":500000}`}},
			files:      []multipartFile{{field: "file", name: "order.pdf", content: pdfBytes}},
			wantStatus: http.StatusBadRequest,
			wantCode:   "validation_error",
			wantField:  "dueOdometerKm",
		},
		{
			name:       "missing maintenance item removes staged file",
			path:       "/api/v1/cars/1/maintenance/99999/complete",
			fields:     []struct{ k, v string }{{"payload", validPayload}},
			files:      []multipartFile{{field: "file", name: "order.pdf", content: pdfBytes}},
			wantStatus: http.StatusNotFound,
			wantCode:   "not_found",
		},
		{
			name:       "malformed payload JSON rejected before staging",
			path:       completePath,
			fields:     []struct{ k, v string }{{"payload", `{not-json`}},
			files:      []multipartFile{{field: "file", name: "order.pdf", content: pdfBytes}},
			wantStatus: http.StatusBadRequest,
			wantCode:   "invalid_json",
		},
		{
			name:       "missing payload field rejected",
			path:       completePath,
			fields:     nil,
			files:      []multipartFile{{field: "file", name: "order.pdf", content: pdfBytes}},
			wantStatus: http.StatusBadRequest,
			wantCode:   "invalid_json",
		},
		{
			name:       "idempotency conflict removes staged file",
			path:       completePath,
			fields:     []struct{ k, v string }{{"payload", validPayload}},
			files:      []multipartFile{{field: "file", name: "order.pdf", content: pdfBytes}},
			headers:    []string{"Idempotency-Key", "used-elsewhere"},
			wantStatus: http.StatusBadRequest,
			wantCode:   "validation_error",
			wantField:  "Idempotency-Key",
		},
		{
			name:       "unsupported file type does not persist completion",
			path:       completePath,
			fields:     []struct{ k, v string }{{"payload", validPayload}},
			files:      []multipartFile{{field: "file", name: "notes.txt", content: []byte("plain text not allowed")}},
			wantStatus: http.StatusUnsupportedMediaType,
			wantCode:   "invalid_attachment",
			wantField:  "file",
		},
		{
			name:       "empty file does not persist completion",
			path:       completePath,
			fields:     []struct{ k, v string }{{"payload", validPayload}},
			files:      []multipartFile{{field: "file", name: "empty.pdf", content: nil}},
			wantStatus: http.StatusBadRequest,
			wantCode:   "invalid_attachment",
			wantField:  "file",
		},
		{
			name:   "multiple files rejected without persisting completion",
			path:   completePath,
			fields: []struct{ k, v string }{{"payload", validPayload}},
			files: []multipartFile{
				{field: "file", name: "one.pdf", content: pdfBytes},
				{field: "file", name: "two.pdf", content: pdfBytes},
			},
			wantStatus: http.StatusBadRequest,
			wantCode:   "invalid_attachment",
			wantField:  "file",
		},
		{
			name:       "file above 10 MB rejected without persisting completion",
			path:       completePath,
			fields:     []struct{ k, v string }{{"payload", validPayload}},
			files:      []multipartFile{{field: "file", name: "huge.pdf", content: append([]byte("%PDF-1.4\n"), bytes.Repeat([]byte{'a'}, domain.MaxAttachmentBytes)...)}},
			wantStatus: http.StatusRequestEntityTooLarge,
			wantCode:   "attachment_too_large",
			wantField:  "file",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			w := multipartCompleteRequest(t, api, tc.path, cookie, tc.fields, tc.files, tc.headers...)
			got := response[stage3Error](t, w, tc.wantStatus).Error
			if got.Code != tc.wantCode || (tc.wantField != "" && got.Field != tc.wantField) {
				t.Fatalf("error = %+v, want code=%q field=%q", got, tc.wantCode, tc.wantField)
			}

			if files := countAttachmentFiles(t, dataDir); files != 0 {
				t.Fatalf("staged attachment leaked on disk: %d files", files)
			}
			overview := response[domain.MaintenanceOverview](t, call("GET", "/maintenance", ""), http.StatusOK)
			if len(overview.Items) != 1 ||
				overview.Items[0].LastDoneDate == nil || *overview.Items[0].LastDoneDate != "2025-12-01" ||
				overview.Items[0].DueDate == nil || *overview.Items[0].DueDate != "2026-12-01" ||
				overview.Items[0].DueOdometerKm == nil || *overview.Items[0].DueOdometerKm != 85000 {
				t.Fatalf("maintenance item mutated on failed completion: %+v", overview.Items)
			}
			logs := response[itemsResponse[domain.ServiceLog]](t, call("GET", "/service-logs", ""), http.StatusOK).Items
			if len(logs) != 1 {
				t.Fatalf("unexpected service logs after failed completion: %+v", logs)
			}
			expenses := response[expensesList](t, call("GET", "/expenses", ""), http.StatusOK).Items
			if len(expenses) != 0 {
				t.Fatalf("unexpected expenses after failed completion: %+v", expenses)
			}
		})
	}
}
