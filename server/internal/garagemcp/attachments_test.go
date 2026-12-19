package garagemcp

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type attachmentTestClient struct {
	session *mcp.ClientSession
	token   string
	digest  [sha256.Size]byte
	item    store.MCPToken
}

func newAttachmentTestSession(t *testing.T, db *store.Store, userID domain.UserID, scopes store.MCPScopes) attachmentTestClient {
	t.Helper()
	token, digest := GenerateToken()
	item, err := db.IssueMCPToken(t.Context(), userID, "attachments-test", digest[:], time.Now(), scopes)
	if err != nil {
		t.Fatal(err)
	}
	a := &adapter{store: db, issuer: "https://garage.example"}
	server := mcp.NewServer(&mcp.Implementation{Name: "test", Version: "1"}, nil)
	a.registerAttachments(server)
	stream := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, &mcp.StreamableHTTPOptions{
		Stateless: true, JSONResponse: true, DisableLocalhostProtection: true,
	})
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx := store.WithActor(r.Context(), userID)
		ctx = context.WithValue(ctx, authenticatedUserKey{}, userID)
		ctx = context.WithValue(ctx, tokenDigestKey{}, digest)
		stream.ServeHTTP(w, r.WithContext(ctx))
	})
	serverHTTP := httptest.NewServer(handler)
	t.Cleanup(serverHTTP.Close)
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil)
	session, err := client.Connect(t.Context(), &mcp.StreamableClientTransport{
		Endpoint: serverHTTP.URL, HTTPClient: &http.Client{Transport: bearerTransport(token)},
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = session.Close() })
	return attachmentTestClient{session: session, token: token, digest: digest, item: item}
}

func callAttachmentTool(t *testing.T, session *mcp.ClientSession, name string, args map[string]any, wantError bool) *mcp.CallToolResult {
	t.Helper()
	result, err := session.CallTool(t.Context(), &mcp.CallToolParams{Name: name, Arguments: args})
	if err != nil {
		t.Fatal(err)
	}
	if result.IsError != wantError {
		t.Fatalf("%s(%v): IsError=%v, content=%+v", name, args, result.IsError, result.Content)
	}
	return result
}

func decodeAttachmentResult[T any](t *testing.T, result *mcp.CallToolResult) T {
	t.Helper()
	data, err := json.Marshal(result.StructuredContent)
	if err != nil {
		t.Fatal(err)
	}
	var out T
	if err := json.Unmarshal(data, &out); err != nil {
		t.Fatalf("decode %s: %v", data, err)
	}
	return out
}

func TestMCPAttachmentLifecycle(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, other := newTestGarage(t)
	ownerCtx := store.WithActor(ctx, owner.UserID)
	car := db.ForCar(owner)
	expense, _, err := car.CreateExpenseWithTemplate(ownerCtx, domain.Expense{
		Date: "2024-01-15", Category: domain.Service, Amount: 100000, Source: domain.Manual,
	}, "service-expense", nil)
	if err != nil {
		t.Fatal(err)
	}
	amount := domain.Kopecks(100000)
	orderInput := store.WorkOrderInput{
		ExpenseID: expense.ID, PaidDate: expense.Date, PaidKopecks: expense.Amount,
		Works: []store.WorkOrderLine{{Title: "ТО", Amount: &amount}},
	}
	order, created, err := car.CommitWorkOrder(ownerCtx, orderInput, "visit-order", "2024-01-20")
	if err != nil || !created {
		t.Fatalf("commit work order: %+v, %v", order, err)
	}
	work, _, err := car.CreateServiceLog(ownerCtx, domain.CreateServiceLogInput{
		Kind: domain.LogService, Title: "Масло", WorkInput: domain.WorkInput{DoneDate: "2024-01-20"},
	}, "service-log")
	if err != nil {
		t.Fatal(err)
	}
	document, _, err := car.CreateServiceLog(ownerCtx, domain.CreateServiceLogInput{
		Kind: domain.LogDocument, Title: "ПТС", WorkInput: domain.WorkInput{DoneDate: "2024-01-10"},
	}, "document-log")
	if err != nil {
		t.Fatal(err)
	}

	client := newAttachmentTestSession(t, db, owner.UserID, store.MCPAttachments)
	tools, err := client.session.ListTools(ctx, nil)
	if err != nil || len(tools.Tools) != 5 {
		t.Fatalf("attachment tools = %+v, %v", tools, err)
	}
	byName := make(map[string]*mcp.Tool, len(tools.Tools))
	for _, tool := range tools.Tools {
		byName[tool.Name] = tool
		a := tool.Annotations
		if a == nil || a.DestructiveHint == nil || a.OpenWorldHint == nil {
			t.Fatalf("incomplete annotations for %s: %+v", tool.Name, a)
		}
		switch tool.Name {
		case "get_attachments":
			if !a.ReadOnlyHint || *a.DestructiveHint || !a.IdempotentHint {
				t.Fatalf("bad read annotations: %+v", a)
			}
		case "upload_attachment":
			if a.ReadOnlyHint || *a.DestructiveHint || a.IdempotentHint {
				t.Fatal("a new request rotates the upload ticket")
			}
		case "attach_file", "restore_attachment":
			if a.ReadOnlyHint || *a.DestructiveHint || !a.IdempotentHint {
				t.Fatalf("bad write annotations for %s: %+v", tool.Name, a)
			}
		case "delete_attachment":
			if a.ReadOnlyHint || !*a.DestructiveHint || !a.IdempotentHint {
				t.Fatalf("bad delete annotations: %+v", a)
			}
		default:
			t.Fatalf("unexpected attachment tool %s", tool.Name)
		}
	}
	if byName["get_attachments"].Meta == nil {
		t.Fatal("missing tool metadata")
	}

	image := []byte("\x89PNG\r\n\x1a\nattachment-test-image")
	imageHash := fmt.Sprintf("%x", sha256.Sum256(image))
	uploadCall := func(key, name, contentType string, data []byte, target map[string]any) attachmentUploadTicket {
		t.Helper()
		result := callAttachmentTool(t, client.session, "upload_attachment", map[string]any{
			"carId": owner.CarID, "idempotencyKey": key, "fileName": name, "contentType": contentType,
			"sizeBytes": len(data), "sha256": fmt.Sprintf("%x", sha256.Sum256(data)),
		}, false)
		return decodeAttachmentResult[attachmentUploadTicket](t, result)
	}
	finishUpload := func(key, name, contentType string, data []byte) string {
		t.Helper()
		ticket := uploadCall(key, name, contentType, data, nil)
		if ticket.UploadToken == "" || ticket.UploadURL != "https://garage.example/api/v1/mcp/attachments" || ticket.ExpiresAt == "" {
			t.Fatalf("unexpected ticket %+v", ticket)
		}
		digest := sha256.Sum256([]byte(ticket.UploadToken))
		stored, err := db.ForCar(owner).FinishMCPAttachmentUpload(ownerCtx, digest[:], sha256Sum(data),
			fmt.Sprintf("users/%d/cars/%d/attachments/%s", owner.UserID, owner.CarID, key+".bin"),
			contentType, int64(len(data)), time.Now())
		if err != nil || !stored {
			t.Fatalf("finish upload: stored=%v err=%v", stored, err)
		}
		return ticket.UploadToken
	}
	_ = imageHash

	for _, bad := range []map[string]any{
		{"carId": owner.CarID, "idempotencyKey": "bad", "fileName": "a.png", "contentType": "text/plain", "sizeBytes": 10, "sha256": imageHash},
		{"carId": owner.CarID, "idempotencyKey": "bad", "fileName": "a.png", "contentType": "image/png", "sizeBytes": 0, "sha256": imageHash},
		{"carId": owner.CarID, "idempotencyKey": "bad", "fileName": " ", "contentType": "image/png", "sizeBytes": 10, "sha256": imageHash},
		{"carId": owner.CarID, "idempotencyKey": "bad", "fileName": "a.png", "contentType": "image/png", "sizeBytes": 10, "sha256": "zz"},
		{"carId": owner.CarID, "idempotencyKey": " ", "fileName": "a.png", "contentType": "image/png", "sizeBytes": 10, "sha256": imageHash},
		{"carId": other.CarID, "idempotencyKey": "bad", "fileName": "a.png", "contentType": "image/png", "sizeBytes": 10, "sha256": imageHash},
		{"carId": owner.CarID, "idempotencyKey": "bad", "fileName": "a.png", "contentType": "image/png", "sizeBytes": int64(domain.MaxAttachmentBytes) + 1, "sha256": imageHash},
	} {
		callAttachmentTool(t, client.session, "upload_attachment", bad, true)
	}

	firstTicket := uploadCall("receipt", "../../чек.png", "image/png", image, nil)
	firstDigest := sha256.Sum256([]byte(firstTicket.UploadToken))
	stored, err := db.ForCar(owner).FinishMCPAttachmentUpload(ownerCtx, firstDigest[:], sha256Sum(image),
		fmt.Sprintf("users/%d/cars/%d/attachments/receipt.png", owner.UserID, owner.CarID), "image/png", int64(len(image)), time.Now())
	if err != nil || !stored {
		t.Fatalf("first upload: %v %v", stored, err)
	}
	replacement := uploadCall("receipt", "../../чек.png", "image/png", image, nil)
	if replacement.UploadToken == firstTicket.UploadToken {
		t.Fatal("new ticket reused the old secret")
	}
	callAttachmentTool(t, client.session, "upload_attachment", map[string]any{
		"carId": owner.CarID, "idempotencyKey": "receipt", "fileName": "other.png", "contentType": "image/png",
		"sizeBytes": len(image), "sha256": imageHash,
	}, true)
	oldDigest := firstDigest
	if _, err := db.ForCar(owner).FinishMCPAttachmentUpload(ownerCtx, oldDigest[:], sha256Sum(image), "users/1/x.png", "image/png", int64(len(image)), time.Now()); err == nil {
		t.Fatal("superseded upload token remained accepted")
	}

	attachArgs := map[string]any{
		"carId": owner.CarID, "idempotencyKey": "attach-receipt", "uploadToken": replacement.UploadToken,
		"targetType": "expense", "targetId": expense.ID,
	}
	attached := decodeAttachmentResult[map[string]any](t, callAttachmentTool(t, client.session, "attach_file", attachArgs, false))
	if attached["created"] != true || attached["id"].(float64) <= 0 {
		t.Fatalf("attach receipt = %+v", attached)
	}
	attachmentID := int64(attached["id"].(float64))
	replayed := decodeAttachmentResult[writeReceipt](t, callAttachmentTool(t, client.session, "attach_file", attachArgs, false))
	if replayed.ID != attachmentID || replayed.Created {
		t.Fatalf("attach replay = %+v", replayed)
	}
	changed := map[string]any{
		"carId": owner.CarID, "idempotencyKey": "attach-receipt", "uploadToken": replacement.UploadToken,
		"targetType": "service_log", "targetId": work.Log.ID,
	}
	callAttachmentTool(t, client.session, "attach_file", changed, true)
	attachedRow, err := car.Attachment(ownerCtx, attachmentID)
	if err != nil || attachedRow.OriginalName != "чек.png" || attachedRow.ExpenseID == nil || *attachedRow.ExpenseID != expense.ID {
		t.Fatalf("saved attachment = %+v err=%v", attachedRow, err)
	}

	pdf := []byte("%PDF-1.4\nwork-order")
	workOrderToken := finishUpload("order-pdf", "наряд.pdf", "application/pdf", pdf)
	callAttachmentTool(t, client.session, "attach_file", map[string]any{
		"carId": owner.CarID, "idempotencyKey": "attach-order", "uploadToken": workOrderToken,
		"targetType": "work_order", "targetId": expense.ID,
	}, false)
	serviceToken := finishUpload("service-pdf", "сервис.pdf", "application/pdf", pdf)
	callAttachmentTool(t, client.session, "attach_file", map[string]any{
		"carId": owner.CarID, "idempotencyKey": "attach-service", "uploadToken": serviceToken,
		"targetType": "service_log", "targetId": work.Log.ID,
	}, false)
	docToken := finishUpload("doc-pdf", "документ.pdf", "application/pdf", pdf)
	callAttachmentTool(t, client.session, "attach_file", map[string]any{
		"carId": owner.CarID, "idempotencyKey": "attach-doc", "uploadToken": docToken,
		"targetType": "document", "targetId": document.Log.ID,
	}, false)
	callAttachmentTool(t, client.session, "attach_file", map[string]any{
		"carId": owner.CarID, "idempotencyKey": "attach-wrong-doc", "uploadToken": finishUpload("wrong-doc", "a.pdf", "application/pdf", pdf),
		"targetType": "document", "targetId": work.Log.ID,
	}, true)
	callAttachmentTool(t, client.session, "attach_file", map[string]any{
		"carId": owner.CarID, "idempotencyKey": "attach-foreign", "uploadToken": finishUpload("foreign", "a.pdf", "application/pdf", pdf),
		"targetType": "expense", "targetId": 999999,
	}, true)
	callAttachmentTool(t, client.session, "attach_file", map[string]any{
		"carId": owner.CarID, "idempotencyKey": "attach-bad-token", "uploadToken": "cku_missing",
		"targetType": "expense", "targetId": expense.ID,
	}, true)

	list := decodeAttachmentResult[attachmentList](t, callAttachmentTool(t, client.session, "get_attachments", map[string]any{"carId": owner.CarID}, false))
	if len(list.Items) != 4 || list.HasMore {
		t.Fatalf("all attachments = %+v", list)
	}
	fileResult := callAttachmentTool(t, client.session, "get_attachments", map[string]any{"carId": owner.CarID, "expenseId": expense.ID}, false)
	byExpense := decodeAttachmentResult[attachmentList](t, fileResult)
	public, _ := json.Marshal([]any{fileResult.Content, fileResult.StructuredContent})
	if strings.Contains(string(public), "cap_") {
		t.Fatal("preview capability leaked to model")
	}
	previews := fileResult.Meta["attachmentPreviews"].(map[string]any)
	previewPath, _ := previews[fmt.Sprint(attachmentID)].(string)
	if len(byExpense.Items) != 2 {
		t.Fatalf("expense attachments = %+v", byExpense)
	}
	for _, item := range byExpense.Items {
		if item.ID == attachmentID {
			if (item.TargetType != "expense" && item.TargetType != "work_order") || previewPath == "" || !strings.Contains(previewPath, "/api/v1/mcp/attachments/preview/cap_") || strings.Contains(previewPath, "/file") {
				t.Fatalf("unsafe preview URL in %+v", item)
			}
		} else if item.TargetType != "work_order" || previews[fmt.Sprint(item.ID)] != nil {
			t.Fatalf("work order item = %+v", item)
		}
	}
	byDoc := decodeAttachmentResult[attachmentList](t, callAttachmentTool(t, client.session, "get_attachments", map[string]any{"carId": owner.CarID, "documentId": document.Log.ID}, false))
	if len(byDoc.Items) != 1 || byDoc.Items[0].TargetType != "document" {
		t.Fatalf("document attachments = %+v", byDoc)
	}
	byOrder := decodeAttachmentResult[attachmentList](t, callAttachmentTool(t, client.session, "get_attachments", map[string]any{"carId": owner.CarID, "workOrderId": expense.ID}, false))
	if len(byOrder.Items) != 2 {
		t.Fatalf("work order attachments = %+v", byOrder)
	}
	byService := decodeAttachmentResult[attachmentList](t, callAttachmentTool(t, client.session, "get_attachments", map[string]any{"carId": owner.CarID, "serviceLogId": work.Log.ID}, false))
	if len(byService.Items) != 1 || byService.Items[0].TargetType != "service_log" {
		t.Fatalf("service attachments = %+v", byService)
	}
	for _, bad := range []map[string]any{
		{"carId": owner.CarID, "expenseId": expense.ID, "serviceLogId": work.Log.ID},
		{"carId": other.CarID},
		{"carId": owner.CarID, "expenseId": 0},
		{"carId": owner.CarID, "limit": 101},
		{"carId": owner.CarID, "workOrderId": work.Log.ID},
		{"carId": owner.CarID, "documentId": work.Log.ID},
	} {
		callAttachmentTool(t, client.session, "get_attachments", bad, true)
	}

	previewSecret, _ := strings.CutPrefix(previewPath, "https://garage.example/api/v1/mcp/attachments/preview/")
	previewDigest := sha256.Sum256([]byte(previewSecret))
	previewFile, err := db.MCPAttachmentPreview(ctx, previewDigest[:], time.Now())
	if err != nil || previewFile.AttachmentID != attachmentID || previewFile.ContentType != "image/png" || previewFile.OwnerID != owner.UserID {
		t.Fatalf("preview capability = %+v err=%v", previewFile, err)
	}

	deleteArgs := map[string]any{"carId": owner.CarID, "attachmentId": attachmentID, "idempotencyKey": "delete-receipt"}
	deleted := decodeAttachmentResult[writeReceipt](t, callAttachmentTool(t, client.session, "delete_attachment", deleteArgs, false))
	if deleted.ID != attachmentID || !deleted.Created {
		t.Fatalf("delete receipt = %+v", deleted)
	}
	replayedDelete := decodeAttachmentResult[writeReceipt](t, callAttachmentTool(t, client.session, "delete_attachment", deleteArgs, false))
	if replayedDelete.ID != attachmentID || replayedDelete.Created {
		t.Fatalf("delete replay = %+v", replayedDelete)
	}
	callAttachmentTool(t, client.session, "delete_attachment", map[string]any{
		"carId": owner.CarID, "attachmentId": attachmentID, "idempotencyKey": "delete-again",
	}, true)
	if _, err := car.Attachment(ownerCtx, attachmentID); err == nil {
		t.Fatal("soft-deleted attachment stayed visible through REST store")
	}
	active := decodeAttachmentResult[attachmentList](t, callAttachmentTool(t, client.session, "get_attachments", map[string]any{"carId": owner.CarID}, false))
	if len(active.Items) != 3 {
		t.Fatalf("soft-deleted attachment listed: %+v", active)
	}
	withDeleted := decodeAttachmentResult[attachmentList](t, callAttachmentTool(t, client.session, "get_attachments", map[string]any{"carId": owner.CarID, "includeDeleted": true}, false))
	foundDeleted := false
	for _, item := range withDeleted.Items {
		if item.ID == attachmentID {
			foundDeleted = true
			if item.DeletedAt == nil {
				t.Fatalf("deleted item leaked preview or missed timestamp: %+v", item)
			}
		}
	}
	if !foundDeleted {
		t.Fatal("includeDeleted hid the soft-deleted row")
	}
	if _, err := db.MCPAttachmentPreview(ctx, previewDigest[:], time.Now()); err == nil {
		t.Fatal("preview capability survived soft delete")
	}
	restoreArgs := map[string]any{"carId": owner.CarID, "attachmentId": attachmentID, "idempotencyKey": "restore-receipt"}
	restored := decodeAttachmentResult[writeReceipt](t, callAttachmentTool(t, client.session, "restore_attachment", restoreArgs, false))
	if restored.ID != attachmentID || !restored.Created {
		t.Fatalf("restore receipt = %+v", restored)
	}
	replayedRestore := decodeAttachmentResult[writeReceipt](t, callAttachmentTool(t, client.session, "restore_attachment", restoreArgs, false))
	if replayedRestore.ID != attachmentID || replayedRestore.Created {
		t.Fatalf("restore replay = %+v", replayedRestore)
	}
	callAttachmentTool(t, client.session, "restore_attachment", map[string]any{
		"carId": owner.CarID, "attachmentId": attachmentID, "idempotencyKey": "restore-again",
	}, true)
	if saved, err := car.Attachment(ownerCtx, attachmentID); err != nil || saved.ID != attachmentID {
		t.Fatalf("restored attachment = %+v err=%v", saved, err)
	}

	revokedTicket := uploadCall("revoked", "a.pdf", "application/pdf", pdf, nil)
	revokedDigest := sha256.Sum256([]byte(revokedTicket.UploadToken))
	if err := db.RevokeMCPToken(ctx, owner.UserID, client.item.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.MCPAttachmentUploadGrant(ctx, revokedDigest[:], time.Now()); err == nil {
		t.Fatal("revoked token kept upload ticket alive")
	}

	invite, _, err := db.CreateFamilyInvite(ctx, owner.UserID, owner.CarID, "family:attachments")
	if err != nil {
		t.Fatal(err)
	}
	_, code, _ := strings.Cut(invite.WithLinks("checkin_bot").URL, "?start=fam_")
	if _, err := db.AdmitGarageMember(ctx, 102, "Editor", code); err != nil {
		t.Fatal(err)
	}
	editorClient := newAttachmentTestSession(t, db, other.UserID, store.MCPAttachments)
	editorCtx := store.WithActor(ctx, other.UserID)
	editorScope := owner
	editorScope.Role, editorScope.ActorID = string(domain.RoleEditor), other.UserID
	editorCar := db.ForCar(editorScope)
	editorExpense, _, err := editorCar.CreateExpenseWithTemplate(editorCtx, domain.Expense{
		Date: "2024-03-01", Category: domain.Wash, Amount: 5000, Source: domain.Manual,
	}, "editor-expense", nil)
	if err != nil {
		t.Fatal(err)
	}
	editorUpload := func(key string) string {
		t.Helper()
		result := callAttachmentTool(t, editorClient.session, "upload_attachment", map[string]any{
			"carId": owner.CarID, "idempotencyKey": key, "fileName": "editor.pdf", "contentType": "application/pdf",
			"sizeBytes": len(pdf), "sha256": fmt.Sprintf("%x", sha256.Sum256(pdf)),
		}, false)
		ticket := decodeAttachmentResult[attachmentUploadTicket](t, result)
		digest := sha256.Sum256([]byte(ticket.UploadToken))
		stored, err := editorCar.FinishMCPAttachmentUpload(editorCtx, digest[:], sha256Sum(pdf),
			fmt.Sprintf("users/%d/cars/%d/attachments/%s.bin", owner.UserID, owner.CarID, key), "application/pdf", int64(len(pdf)), time.Now())
		if err != nil || !stored {
			t.Fatalf("editor upload: %v %v", stored, err)
		}
		return ticket.UploadToken
	}
	callAttachmentTool(t, editorClient.session, "attach_file", map[string]any{
		"carId": owner.CarID, "idempotencyKey": "editor-owner-expense", "uploadToken": editorUpload("denied"),
		"targetType": "expense", "targetId": expense.ID,
	}, true)
	ownAttach := decodeAttachmentResult[writeReceipt](t, callAttachmentTool(t, editorClient.session, "attach_file", map[string]any{
		"carId": owner.CarID, "idempotencyKey": "editor-own-expense", "uploadToken": editorUpload("allowed"),
		"targetType": "expense", "targetId": editorExpense.ID,
	}, false))
	if ownAttach.ID <= 0 || !ownAttach.Created {
		t.Fatalf("editor own attach = %+v", ownAttach)
	}
	callAttachmentTool(t, editorClient.session, "delete_attachment", map[string]any{
		"carId": owner.CarID, "attachmentId": attachmentID, "idempotencyKey": "editor-delete-owner",
	}, true)
	callAttachmentTool(t, editorClient.session, "delete_attachment", map[string]any{
		"carId": owner.CarID, "attachmentId": ownAttach.ID, "idempotencyKey": "editor-delete-own",
	}, false)
	callAttachmentTool(t, client.session, "restore_attachment", map[string]any{
		"carId": owner.CarID, "attachmentId": ownAttach.ID, "idempotencyKey": "owner-restore-editor",
	}, false)
	callAttachmentTool(t, editorClient.session, "delete_attachment", map[string]any{
		"carId": other.CarID, "attachmentId": ownAttach.ID, "idempotencyKey": "foreign-car",
	}, true)
}

func sha256Sum(data []byte) []byte {
	sum := sha256.Sum256(data)
	return sum[:]
}
