package httpapi_test

import (
	"bytes"
	crand "crypto/rand"
	"crypto/sha256"
	"fmt"
	"image"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func TestMCPAttachmentUploadAndPreview(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	dir := t.TempDir()
	garage := openGarage(t, dir, devConfig(), "")
	api := garage.handler
	cookie := devLogin(t, api)
	carID := listCars(t, api, cookie)[0].ID
	carPath := carPath(carID)
	expense := response[testExpense](t, request(api, "POST", carPath+"/expenses", fuelExpense, cookie), http.StatusCreated)

	issued := response[issuedToken](t, request(api, "POST", tokenEndpoint, `{"name":"files","scopes":["attachments"]}`, cookie), http.StatusCreated)
	user, err := garage.db.EnsureUserWithDefaultCar(ctx, ownerID, "")
	if err != nil {
		t.Fatal(err)
	}
	scope, err := garage.db.ActiveCarScope(ctx, user.ID)
	if err != nil {
		t.Fatal(err)
	}
	car := garage.db.ForCar(scope)
	actorCtx := store.WithActor(ctx, user.ID)
	tokenDigest := sha256.Sum256([]byte(issued.Token))
	imageData := jpegWithGPS(t, 1600, 800)
	imageHash := sha256.Sum256(imageData)
	pdfData := []byte("%PDF-1.4\nreceipt\n")
	pdfHash := sha256.Sum256(pdfData)

	prepare := func(key, name, contentType string, hash [32]byte, size int64) (string, [32]byte) {
		t.Helper()
		secret := "cku_" + crand.Text() + crand.Text()
		digest := sha256.Sum256([]byte(secret))
		if _, err := car.PrepareMCPAttachment(actorCtx, tokenDigest[:], digest[:], "mcp:upload_attachment:"+key,
			store.MCPAttachmentUploadFile{Name: name, ContentType: contentType, SizeBytes: size, SHA256: hash[:]}, time.Now()); err != nil {
			t.Fatalf("prepare %s: %v", key, err)
		}
		return secret, digest
	}
	send := func(secret string, data []byte, headers ...string) *httptest.ResponseRecorder {
		t.Helper()
		return request(api, "POST", oauthResource+"/attachments", string(data), nil,
			append([]string{"Authorization", "Bearer " + secret}, headers...)...)
	}
	requireStatus(t, send(issued.Token, imageData), http.StatusUnauthorized)
	requireStatus(t, send("cku_missing", imageData), http.StatusUnauthorized)

	secret, digest := prepare("good", "чек.jpg", "image/jpeg", imageHash, int64(len(imageData)))
	requireStatus(t, send(secret, imageData, "Origin", "https://example.org"), http.StatusForbidden)
	requireErrorCode(t, send(secret, []byte("wrong bytes")), http.StatusBadRequest, "file_mismatch", "file")

	badSecret, _ := prepare("bad-magic", "bad.png", "image/png", func() [32]byte {
		return sha256.Sum256([]byte("plain text not an image"))
	}(), int64(len("plain text not an image")))
	requireErrorCode(t, send(badSecret, []byte("plain text not an image")), http.StatusUnsupportedMediaType, "invalid_attachment", "file")

	shortSecret, _ := prepare("short", "short.jpg", "image/jpeg", imageHash, int64(len(imageData)+1))
	requireErrorCode(t, send(shortSecret, imageData), http.StatusBadRequest, "file_mismatch", "file")

	expiredSecret, expiredDigest := prepare("expired", "expired.jpg", "image/jpeg", imageHash, int64(len(imageData)))
	if _, err := garage.db.DB.ExecContext(ctx, "UPDATE mcp_attachment_uploads SET expires_at=0 WHERE digest=?", expiredDigest[:]); err != nil {
		t.Fatal(err)
	}
	requireStatus(t, send(expiredSecret, imageData), http.StatusUnauthorized)

	tooLargeSecret, _ := prepare("large", "large.jpg", "image/jpeg", imageHash, int64(len(imageData)))
	requireErrorCode(t, send(tooLargeSecret, bytes.Repeat([]byte("x"), domain.MaxAttachmentBytes+1)), http.StatusRequestEntityTooLarge, "attachment_too_large", "file")

	requireStatus(t, send(secret, imageData), http.StatusNoContent)
	if countAttachmentFiles(t, dir) != 1 {
		t.Fatalf("attachment files after upload = %d, want 1", countAttachmentFiles(t, dir))
	}
	requireStatus(t, send(secret, imageData), http.StatusNoContent)
	if countAttachmentFiles(t, dir) != 1 {
		t.Fatalf("attachment files after upload replay = %d, want 1", countAttachmentFiles(t, dir))
	}
	var uploadedPath string
	if err := garage.db.DB.QueryRowContext(ctx, "SELECT uploaded_path FROM mcp_attachment_uploads WHERE digest=?", digest[:]).Scan(&uploadedPath); err != nil || uploadedPath == "" || !strings.Contains(uploadedPath, fmt.Sprintf("users/%d/cars/%d/attachments/", user.ID, carID)) {
		t.Fatalf("uploaded path = %q, err = %v", uploadedPath, err)
	}

	storedBytes, err := os.ReadFile(filepath.Join(dir, "uploads", uploadedPath))
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Equal(storedBytes, imageData) || bytes.Contains(storedBytes, []byte("Exif\x00\x00")) {
		t.Fatal("stored JPEG retained EXIF GPS metadata")
	}

	attID, created, err := car.MCPAttachUploaded(actorCtx, digest[:], nil, "expense", expense.ID, "mcp:attach_file:receipt", time.Now())
	if err != nil || !created || attID <= 0 {
		t.Fatalf("attach uploaded: id=%d created=%v err=%v", attID, created, err)
	}
	if _, _, err := car.MCPAttachUploaded(actorCtx, digest[:], nil, "expense", expense.ID, "mcp:attach_file:reuse", time.Now()); err == nil {
		t.Fatal("consumed upload ticket was reused")
	}
	var contentType, originalName string
	var size int64
	if err := garage.db.DB.QueryRowContext(ctx, "SELECT content_type, original_name, size_bytes FROM attachments WHERE id=?", attID).Scan(&contentType, &originalName, &size); err != nil ||
		contentType != "image/jpeg" || originalName != "чек.jpg" || size != int64(len(storedBytes)) {
		t.Fatalf("saved attachment = %q %q %d, err=%v", contentType, originalName, size, err)
	}

	listed := response[itemsResponse[completeAttachment]](t, request(api, "GET", fmt.Sprintf("%s/attachments?expenseId=%d", carPath, expense.ID), "", cookie), http.StatusOK)
	if len(listed.Items) != 1 || listed.Items[0].ID != attID || listed.Items[0].FileURL == "" {
		t.Fatalf("REST attachment list = %+v", listed)
	}
	fileW := request(api, "GET", listed.Items[0].FileURL+"?download=1", "", cookie)
	requireStatus(t, fileW, http.StatusOK)
	if !bytes.Equal(fileW.Body.Bytes(), storedBytes) {
		t.Fatal("download differs from the sanitized file")
	}

	previewSecret := "cap_" + crand.Text() + crand.Text()
	previewDigest := sha256.Sum256([]byte(previewSecret))
	if err := car.MCPCreateAttachmentPreviews(actorCtx, tokenDigest[:], []store.MCPAttachmentPreviewTicket{{AttachmentID: attID, Digest: previewDigest[:]}}, time.Now()); err != nil {
		t.Fatal(err)
	}
	previewURL := "https://garage.example/api/v1/mcp/attachments/preview/" + previewSecret
	preview := request(api, "GET", previewURL, "", nil)
	requireStatus(t, preview, http.StatusOK)
	if preview.Header().Get("Content-Type") != "image/jpeg" || preview.Header().Get("Cache-Control") != "private, no-store" ||
		preview.Header().Get("Referrer-Policy") != "no-referrer" || preview.Header().Get("X-Content-Type-Options") != "nosniff" ||
		bytes.Contains(preview.Body.Bytes(), []byte(privateImageMetadata)) {
		t.Fatalf("unsafe preview headers or metadata: %v", preview.Header())
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(preview.Body.Bytes()))
	if err != nil || cfg.Width != 1080 || cfg.Height != 540 {
		t.Fatalf("preview size = %+v, err=%v", cfg, err)
	}
	requireStatus(t, request(api, "GET", "https://garage.example/api/v1/mcp/attachments/preview/cap_missing", "", nil), http.StatusNotFound)
	requireStatus(t, request(api, "GET", "http://garage.example/api/v1/mcp/attachments/preview/"+previewSecret, "", nil), http.StatusForbidden)

	if _, _, err := car.MCPDeleteAttachment(actorCtx, attID, "mcp:delete_attachment:receipt"); err != nil {
		t.Fatal(err)
	}
	deletedList := response[itemsResponse[completeAttachment]](t, request(api, "GET", fmt.Sprintf("%s/attachments?expenseId=%d", carPath, expense.ID), "", cookie), http.StatusOK)
	if len(deletedList.Items) != 0 {
		t.Fatalf("soft-deleted attachment listed: %+v", deletedList)
	}
	requireStatus(t, request(api, "GET", listed.Items[0].FileURL, "", cookie), http.StatusNotFound)
	requireStatus(t, request(api, "GET", previewURL, "", nil), http.StatusNotFound)
	if _, _, err := car.MCPRestoreAttachment(actorCtx, attID, "mcp:restore_attachment:receipt"); err != nil {
		t.Fatal(err)
	}
	restoredList := response[itemsResponse[completeAttachment]](t, request(api, "GET", fmt.Sprintf("%s/attachments?expenseId=%d", carPath, expense.ID), "", cookie), http.StatusOK)
	if len(restoredList.Items) != 1 || restoredList.Items[0].ID != attID {
		t.Fatalf("restored attachment list = %+v", restoredList)
	}
	requireStatus(t, request(api, "GET", previewURL, "", nil), http.StatusOK)

	pdfSecret, pdfDigest := prepare("pdf", "документ.pdf", "application/pdf", pdfHash, int64(len(pdfData)))
	requireStatus(t, send(pdfSecret, pdfData), http.StatusNoContent)
	document, _, err := car.CreateServiceLog(actorCtx, domain.CreateServiceLogInput{
		Kind: domain.LogDocument, Title: "Полис", WorkInput: domain.WorkInput{DoneDate: "2026-01-10"},
	}, "document")
	if err != nil {
		t.Fatal(err)
	}
	docAttID, created, err := car.MCPAttachUploaded(actorCtx, pdfDigest[:], nil, "document", document.Log.ID, "mcp:attach_file:document", time.Now())
	if err != nil || !created || docAttID <= 0 {
		t.Fatalf("attach document: id=%d created=%v err=%v", docAttID, created, err)
	}
	pdfPreviewSecret := "cap_" + crand.Text() + crand.Text()
	pdfPreviewDigest := sha256.Sum256([]byte(pdfPreviewSecret))
	if err := car.MCPCreateAttachmentPreviews(actorCtx, tokenDigest[:], []store.MCPAttachmentPreviewTicket{{AttachmentID: docAttID, Digest: pdfPreviewDigest[:]}}, time.Now()); err != nil {
		t.Fatal(err)
	}
	requireStatus(t, request(api, "GET", "https://garage.example/api/v1/mcp/attachments/preview/"+pdfPreviewSecret, "", nil), http.StatusNotFound)

	revokedSecret, _ := prepare("revoked", "revoked.jpg", "image/jpeg", imageHash, int64(len(imageData)))
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d", tokenEndpoint, issued.Item.ID), "", cookie), http.StatusNoContent)
	requireStatus(t, send(revokedSecret, imageData), http.StatusUnauthorized)
	requireStatus(t, request(api, "GET", previewURL, "", nil), http.StatusNotFound)
}
