package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image/jpeg"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"checkin/server/internal/accountdeletion"
	"checkin/server/internal/backup"
	"checkin/server/internal/botchat"
	"checkin/server/internal/domain"
	"filippo.io/age"
	"github.com/go-telegram/bot/models"
)

func multipartRequest(t *testing.T, handler http.Handler, path string, cookie *http.Cookie, fieldName, fileName string, content []byte, fields map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	for k, v := range fields {
		if err := writer.WriteField(k, v); err != nil {
			t.Fatal(err)
		}
	}
	part, err := writer.CreateFormFile(fieldName, fileName)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write(content); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(http.MethodPost, path, &body)
	r.Header.Set("Content-Type", writer.FormDataContentType())
	if cookie != nil {
		r.AddCookie(cookie)
	}
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	return w
}

type noopBotMessenger struct{}

func (noopBotMessenger) Send(context.Context, int64, botchat.OutgoingMessage) (int, error) {
	return 0, nil
}
func (noopBotMessenger) SendDocument(context.Context, int64, string, io.Reader, botchat.OutgoingMessage) error {
	return nil
}
func (noopBotMessenger) Edit(context.Context, int64, int, botchat.OutgoingMessage) error {
	return nil
}
func (noopBotMessenger) ConfigureChat(context.Context, int64, string, []models.BotCommand) error {
	return nil
}
func (noopBotMessenger) AnswerCallback(context.Context, string, string) error { return nil }
func (noopBotMessenger) DownloadFile(_ context.Context, _ string, _ int64) ([]byte, string, error) {
	return nil, "", nil
}

func TestStage4RequiresSession(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	for _, ep := range []struct{ method, path string }{
		{"GET", "/attachments?expenseId=1"},
		{"POST", "/attachments"},
		{"DELETE", "/attachments/1"},
		{"GET", "/attachments/1/file"},
		{"GET", "/search?q=test"},
		{"GET", "/analytics/compare?from=2026-12-01&to=2026-12-31"},
		{"GET", "/expenses/csv/export"},
		{"POST", "/expenses/csv/import"},
	} {
		t.Run(ep.method+ep.path, func(t *testing.T) {
			requireStatus(t, request(api, ep.method, "/api/v1/cars/1"+ep.path, "", nil), http.StatusUnauthorized)
		})
	}
}

// Stage 4 end-to-end readiness test:
// - Quick expense from Telegram chat is found via search and edited in web API
// - Past repair is found via Cyrillic case-insensitive search
// - Receipt image & PDF work order attach, stream, and survive backup -> restore in a clean instance
// - Period & category comparison sums exact integer kopecks
// - CSV export & import round-trip without duplicates and reject invalid rows atomically
func TestStage4EndToEndAndCleanRestore(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	dataDir := t.TempDir()
	garage := openGarage(t, dataDir, devConfig(), "")
	cookie := devLogin(t, garage.handler)
	call := func(method, path, body string) *httptest.ResponseRecorder {
		return request(garage.handler, method, "/api/v1/cars/1"+path, body, cookie)
	}

	// 1. Simulate quick expense from Telegram chat.
	chatSvc, err := botchat.New(garage.db, filepath.Join(dataDir, "uploads"), "", noopBotMessenger{}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	chatSvc.HandleUpdate(ctx, &models.Update{
		Message: &models.Message{
			From: &models.User{ID: ownerID},
			Chat: models.Chat{ID: ownerID, Type: models.ChatTypePrivate},
			Text: "бензин 3200, 42 л, 84200 км Лукойл",
		},
	})

	// 2. Create a past repair (Nov 2026) and a Dec 2026 wash expense for comparison.
	logRes := response[stage3Result](t, call("POST", "/service-logs", `{
		"kind":"repair",
		"title":"Замена ступичного подшипника",
		"doneDate":"2026-11-15",
		"odometerKm":83500,
		"amountKopecks":950000,
		"comment":"Правое переднее колесо"
	}`), http.StatusCreated)

	requireStatus(t, call("POST", "/expenses", `{
		"date":"2026-12-05",
		"category":"wash",
		"amountKopecks":100000,
		"comment":"Мойка кузова"
	}`), http.StatusCreated)

	// 3. Search finds the Telegram chat expense and lets us edit it in the web API.
	type searchPayload struct {
		Query               string              `json:"query"`
		Expenses            []domain.Expense    `json:"expenses"`
		ServiceLogs         []domain.ServiceLog `json:"serviceLogs"`
		TotalExpenseKopecks int64               `json:"totalExpenseKopecks"`
	}
	expSearch := response[searchPayload](t, call("GET", "/search?q=%D0%BB%D1%83%D0%BA%D0%BE%D0%B9%D0%BB", ""), http.StatusOK)
	if len(expSearch.Expenses) != 1 || expSearch.Expenses[0].Amount != 320000 {
		t.Fatalf("search for chat expense = %+v", expSearch)
	}
	chatExpenseID := expSearch.Expenses[0].ID

	edited := response[domain.Expense](t, call("PATCH", fmt.Sprintf("/expenses/%d", chatExpenseID), `{
		"amountKopecks":325050,
		"comment":"Лукойл АИ-95 ЭКТО"
	}`), http.StatusOK)
	if edited.Amount != 325050 {
		t.Fatalf("edited chat expense = %+v", edited)
	}

	// 4. Search finds the past repair using lowercase Cyrillic substring.
	repairSearch := response[searchPayload](t, call("GET", "/search?q=%D0%BF%D0%BE%D0%B4%D1%88%D0%B8%D0%BF%D0%BD%D0%B8%D0%BA", ""), http.StatusOK)
	if len(repairSearch.ServiceLogs) != 1 || repairSearch.ServiceLogs[0].ID != logRes.Log.ID {
		t.Fatalf("search for past repair = %+v", repairSearch)
	}

	// 5. Attach JPEG receipt to expense and PDF work order to service log.
	jpegBytes := attachmentJPEG(t)
	expAttW := multipartRequest(t, garage.handler, "/api/v1/cars/1/attachments", cookie, "file", "receipt.jpg", jpegBytes, map[string]string{
		"expenseId": fmt.Sprintf("%d", chatExpenseID),
	})
	type attResp struct {
		ID      int64  `json:"id"`
		FileURL string `json:"fileUrl"`
	}
	expAtt := response[attResp](t, expAttW, http.StatusCreated)

	pdfBytes := []byte("%PDF-1.4\nwork-order-pdf-bytes\n")
	logAttW := multipartRequest(t, garage.handler, "/api/v1/cars/1/attachments", cookie, "file", "order.pdf", pdfBytes, map[string]string{
		"serviceLogId": fmt.Sprintf("%d", logRes.Log.ID),
	})
	logAtt := response[attResp](t, logAttW, http.StatusCreated)

	// Reject unsupported file types cleanly.
	badFileW := multipartRequest(t, garage.handler, "/api/v1/cars/1/attachments", cookie, "file", "script.txt", []byte("plain text not allowed"), map[string]string{
		"expenseId": fmt.Sprintf("%d", chatExpenseID),
	})
	requireStatus(t, badFileW, http.StatusUnsupportedMediaType)

	// The explicit download of the original returns the stored bytes.
	fileW := request(garage.handler, "GET", expAtt.FileURL+"?download=1", "", cookie)
	requireStatus(t, fileW, http.StatusOK)
	storedJPEG := fileW.Body.Bytes()
	if cfg, err := jpeg.DecodeConfig(bytes.NewReader(storedJPEG)); err != nil || cfg.Width != 32 || cfg.Height != 24 ||
		fileW.Header().Get("Content-Type") != "image/jpeg" || bytes.Equal(storedJPEG, jpegBytes) {
		t.Fatalf("streamed JPEG attachment was not normalized: %+v, %v", cfg, err)
	}

	// 6. Compare two periods in exact kopecks.
	var cmp struct {
		Current struct {
			TotalKopecks int64 `json:"totalKopecks"`
		} `json:"current"`
		Previous struct {
			TotalKopecks int64 `json:"totalKopecks"`
		} `json:"previous"`
		DeltaKopecks int64 `json:"deltaKopecks"`
	}
	cmpW := call("GET", "/analytics/compare?from=2026-12-01&to=2026-12-31&compareFrom=2026-11-01&compareTo=2026-11-30", "")
	requireStatus(t, cmpW, http.StatusOK)
	if err := json.Unmarshal(cmpW.Body.Bytes(), &cmp); err != nil {
		t.Fatal(err)
	}
	if cmp.Previous.TotalKopecks != 950000 {
		t.Fatalf("compare previous total = %d, want 950000", cmp.Previous.TotalKopecks)
	}
	if cmp.Current.TotalKopecks < 100000 {
		t.Fatalf("compare current total = %d, want >= 100000", cmp.Current.TotalKopecks)
	}

	// 7. CSV Export & Import round-trip + deduplication + invalid row rejection.
	csvW := call("GET", "/expenses/csv/export", "")
	requireStatus(t, csvW, http.StatusOK)
	exportedCSV := csvW.Body.Bytes()
	if !strings.Contains(string(exportedCSV), "3250.50") {
		t.Fatalf("exported CSV missing edited expense amount: %s", string(exportedCSV))
	}

	dupW := multipartRequest(t, garage.handler, "/api/v1/cars/1/expenses/csv/import", cookie, "file", "export.csv", exportedCSV, nil)
	dupRes := response[domain.CSVImportResult](t, dupW, http.StatusOK)
	if dupRes.Imported != 0 || dupRes.Skipped < 3 {
		t.Fatalf("expected all duplicates skipped, got %+v", dupRes)
	}

	ruCSV := []byte("\xEF\xBB\xBFДата;Категория;Сумма;Пробег;Комментарий\n01.10.2026;Парковка;450,50;83000;Паркинг в центре\n")
	impW := multipartRequest(t, garage.handler, "/api/v1/cars/1/expenses/csv/import", cookie, "file", "ru.csv", ruCSV, nil)
	impRes := response[domain.CSVImportResult](t, impW, http.StatusOK)
	if impRes.Imported != 1 || impRes.Skipped != 0 {
		t.Fatalf("expected 1 imported Russian CSV row, got %+v", impRes)
	}

	badCSV := []byte("date,category,amount_rub\n2026-10-02,fuel,1000\n2026-10-03,fuel,-50\n")
	badCSVW := multipartRequest(t, garage.handler, "/api/v1/cars/1/expenses/csv/import", cookie, "file", "bad.csv", badCSV, nil)
	requireStatus(t, badCSVW, http.StatusBadRequest)

	requireStatus(t, request(garage.handler, "GET", "/api/v1/backup", "", cookie), http.StatusNotFound)
	tpl := response[templatePayload](t, call("POST", "/templates", `{
		"name": "Парковка центр",
		"category": "parking",
		"amountKopecks": 45000,
		"comment": "Подземный паркинг"
	}`), http.StatusCreated)
	requireStatus(t, call("POST", "/expenses", fmt.Sprintf(`{"category":"parking","amountKopecks":45000,"templateId":%d}`, tpl.ID)), http.StatusCreated)

	identity, err := age.GenerateHybridIdentity()
	if err != nil {
		t.Fatal(err)
	}
	registry := accountdeletion.NewRegistry()
	if err := registry.Save(filepath.Join(dataDir, accountdeletion.RegistryName)); err != nil {
		t.Fatal(err)
	}
	var archive bytes.Buffer
	if err := backup.Create(ctx, garage.db, dataDir, "-", &archive, []age.Recipient{identity.Recipient()}); err != nil {
		t.Fatal(err)
	}
	decrypted, err := age.Decrypt(&archive, identity)
	if err != nil {
		t.Fatal(err)
	}
	cleanDir := filepath.Join(t.TempDir(), "clean-garage")
	report, err := backup.RestoreArchive(ctx, decrypted, cleanDir, backup.RestoreOptions{Registry: registry})
	if err != nil {
		t.Fatalf("restore operator backup: %v", err)
	}
	if report.AttachmentsVerified != 2 {
		t.Fatalf("expected 2 verified attachments in restored backup, got %+v", report)
	}

	// Open a fresh server handler on the restored clean directory and verify everything over HTTP!
	cleanGarage := openSQLiteGarage(t, cleanDir, devConfig(), "")
	requireStatus(t, request(cleanGarage.handler, "GET", expAtt.FileURL, "", cookie), http.StatusUnauthorized)
	cleanCookie := devLogin(t, cleanGarage.handler)

	restoredList := response[templateListPayload](t, request(cleanGarage.handler, "GET", "/api/v1/cars/1/templates", "", cleanCookie), http.StatusOK)
	if len(restoredList.Items) != 1 || restoredList.Items[0].Name != "Парковка центр" ||
		restoredList.Items[0].UseCount != 1 || restoredList.Items[0].LastUsedAt == nil ||
		restoredList.Items[0].AmountKopecks == nil || *restoredList.Items[0].AmountKopecks != 45000 {
		t.Fatalf("restored templates mismatch: %+v", restoredList.Items)
	}

	r1 := request(cleanGarage.handler, "GET", expAtt.FileURL+"?download=1", "", cleanCookie)
	requireStatus(t, r1, http.StatusOK)
	if !bytes.Equal(r1.Body.Bytes(), storedJPEG) {
		t.Fatalf("restored instance JPEG receipt mismatch")
	}

	r2 := request(cleanGarage.handler, "GET", logAtt.FileURL, "", cleanCookie)
	requireStatus(t, r2, http.StatusOK)
	if !bytes.Equal(r2.Body.Bytes(), pdfBytes) {
		t.Fatalf("restored instance PDF work order mismatch")
	}

	restoredSearch := response[searchPayload](t, request(cleanGarage.handler, "GET", "/api/v1/cars/1/search?q=%D0%BF%D0%BE%D0%B4%D1%88%D0%B8%D0%BF%D0%BD%D0%B8%D0%BA", "", cleanCookie), http.StatusOK)
	if len(restoredSearch.ServiceLogs) != 1 || restoredSearch.ServiceLogs[0].AttachmentCount != 1 {
		t.Fatalf("restored instance repair search = %+v", restoredSearch)
	}

	// Verify deleting an expense also deletes its attachment file from disk on the clean instance.
	carStore := cleanGarage.db.ForCar(domain.CarScope{UserID: 1, CarID: 1})
	attsBefore, err := carStore.AttachmentsForExpense(ctx, chatExpenseID)
	if err != nil || len(attsBefore) != 1 {
		t.Fatalf("attachments before delete = %+v, err = %v", attsBefore, err)
	}
	attDiskPath := filepath.Join(cleanDir, "uploads", filepath.FromSlash(attsBefore[0].FilePath))
	requireStatus(t, request(cleanGarage.handler, "DELETE", fmt.Sprintf("/api/v1/cars/1/expenses/%d", chatExpenseID), "", cleanCookie), http.StatusNoContent)
	if _, err := os.Stat(attDiskPath); !os.IsNotExist(err) {
		t.Fatalf("expected attachment file %s to be deleted with expense, stat err = %v", attDiskPath, err)
	}
}
