package garagemcp

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"checkin/server/internal/uploads"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type uploadAttachmentInput struct {
	CarID          domain.CarID `json:"carId" jsonschema:"Explicit ID of the active car from list_cars."`
	IdempotencyKey string       `json:"idempotencyKey" jsonschema:"Required non-blank client key up to 128 characters. Reuse only for the same file metadata."`
	FileName       string       `json:"fileName" jsonschema:"Original file name shown in the garage, 1 to 120 characters."`
	ContentType    string       `json:"contentType" jsonschema:"Supported type: image/jpeg, image/png, image/webp, or application/pdf."`
	SizeBytes      int64        `json:"sizeBytes" jsonschema:"Exact file size in bytes, 1 to 10485760 (10 MiB)."`
	SHA256         string       `json:"sha256" jsonschema:"Hex SHA-256 of the exact file bytes shown to the user."`
}

type attachmentUploadTicket struct {
	UploadURL   string `json:"uploadUrl"`
	UploadToken string `json:"uploadToken"`
	ExpiresAt   string `json:"expiresAt"`
}

type attachFileInput struct {
	SHA256         string       `json:"sha256,omitempty" jsonschema:"SHA-256 of the original file for retries across replacement tickets."`
	CarID          domain.CarID `json:"carId" jsonschema:"Explicit ID of the active car from list_cars."`
	IdempotencyKey string       `json:"idempotencyKey" jsonschema:"Required non-blank client key up to 128 characters. Reuse only to retry this same link."`
	UploadToken    string       `json:"uploadToken" jsonschema:"Upload token returned by upload_attachment after the bytes were uploaded. Never display it."`
	TargetType     string       `json:"targetType" jsonschema:"Target kind: expense, service_log, work_order, or document."`
	TargetID       int64        `json:"targetId" jsonschema:"Positive ID on this car: expenseId for expense, serviceLogId for service_log or document, or the work order's expenseId for work_order."`
}

type attachmentTarget struct {
	CarID          domain.CarID `json:"carId" jsonschema:"Explicit ID of the active car from list_cars."`
	AttachmentID   int64        `json:"attachmentId" jsonschema:"ID of the attachment on this car."`
	IdempotencyKey string       `json:"idempotencyKey" jsonschema:"Required non-blank client key up to 128 characters. Reuse only to retry this same action."`
}

type getAttachmentsInput struct {
	CarID          domain.CarID `json:"carId" jsonschema:"Explicit ID of the car from list_cars."`
	ExpenseID      *int64       `json:"expenseId,omitempty" jsonschema:"Filter by expense ID. Use only one filter."`
	ServiceLogID   *int64       `json:"serviceLogId,omitempty" jsonschema:"Filter by service log ID."`
	WorkOrderID    *int64       `json:"workOrderId,omitempty" jsonschema:"Filter by work order ID (its expenseId)."`
	DocumentID     *int64       `json:"documentId,omitempty" jsonschema:"Filter by document service log ID."`
	IncludeDeleted bool         `json:"includeDeleted,omitempty" jsonschema:"Include soft-deleted attachments so their IDs can be restored."`
	Limit          *int         `json:"limit,omitempty" jsonschema:"Page size from 1 to 100. Default 50."`
}

type attachmentItem struct {
	ID           int64   `json:"id"`
	TargetType   string  `json:"targetType"`
	TargetID     int64   `json:"targetId"`
	ExpenseID    *int64  `json:"expenseId,omitempty"`
	ServiceLogID *int64  `json:"serviceLogId,omitempty"`
	OriginalName string  `json:"originalName"`
	ContentType  string  `json:"contentType"`
	SizeBytes    int64   `json:"sizeBytes"`
	CreatedAt    string  `json:"createdAt"`
	DeletedAt    *string `json:"deletedAt,omitempty"`
}

type attachmentList struct {
	Items   []attachmentItem `json:"items"`
	HasMore bool             `json:"hasMore"`
}

func (a *adapter) attachmentStore(ctx context.Context, carID *domain.CarID, tool string) (mcpAttachmentWriteStore, error) {
	return a.carStore(ctx, carID, tool)
}

func (a *adapter) registerAttachments(server *mcp.Server) {
	read := readTool("get_attachments", "List attachments",
		"List receipts, photos, work orders and documents for an explicit car, optionally filtered by expense, service log, work order or document. Private image previews are available to the app only.")
	read.Annotations.IdempotentHint = true
	mcp.AddTool(server, read, a.getAttachments)

	upload := writeTool("upload_attachment", "Upload attachment",
		"After the user confirms the car and exact file, request a ticket. Within 5 minutes POST the exact raw bytes (not multipart, no redirects) with Content-Type application/octet-stream and Authorization: Bearer <uploadToken> to uploadUrl. Never display the token. Reusing the same key and metadata replaces the previous ticket.")
	*upload.Annotations.DestructiveHint = false
	upload.Annotations.IdempotentHint = false
	mcp.AddTool(server, upload, a.prepareAttachment)

	attach := writeTool("attach_file", "Attach uploaded file",
		"After upload_attachment succeeds and the bytes are uploaded, link that file to an expense, service log, work order or document on the same active car. Confirm the car and target with the user first. Retrying the same key and target returns the same attachment ID with created=false.")
	*attach.Annotations.DestructiveHint = false
	mcp.AddTool(server, attach, a.attachFile)

	remove := writeTool("delete_attachment", "Delete attachment",
		"Soft-delete an attachment so it disappears from normal lists and previews but can be restored later. Confirm the car and attachment ID with the user first. Family editors can delete only their own attachments and records.")
	*remove.Annotations.DestructiveHint = true
	mcp.AddTool(server, remove, a.deleteAttachment)

	restore := writeTool("restore_attachment", "Restore attachment",
		"Restore a previously soft-deleted attachment while its record and file still exist. Confirm the car and attachment ID with the user first.")
	*restore.Annotations.DestructiveHint = false
	mcp.AddTool(server, restore, a.restoreAttachment)
}

func (a *adapter) prepareAttachment(ctx context.Context, _ *mcp.CallToolRequest, in uploadAttachmentInput) (*mcp.CallToolResult, attachmentUploadTicket, error) {
	const tool = "upload_attachment"
	key, err := mcpIdempotencyKey(tool, in.IdempotencyKey)
	if err != nil {
		return nil, attachmentUploadTicket{}, err
	}
	hash, err := hex.DecodeString(strings.TrimSpace(in.SHA256))
	if err != nil || len(hash) != sha256.Size {
		return nil, attachmentUploadTicket{}, &domain.ValidationError{Field: "sha256", Message: "ожидается SHA-256 из 64 шестнадцатеричных символов"}
	}
	contentType := strings.ToLower(strings.TrimSpace(in.ContentType))
	if !domain.ValidAttachmentContentType(contentType) {
		return nil, attachmentUploadTicket{}, &domain.ValidationError{Field: "contentType", Message: "поддерживаются JPEG, PNG, WebP и PDF"}
	}
	name := uploads.DisplayName(in.FileName, contentType)
	if strings.TrimSpace(in.FileName) == "" {
		return nil, attachmentUploadTicket{}, &domain.ValidationError{Field: "fileName", Message: "укажите имя файла"}
	}
	if in.SizeBytes <= 0 || in.SizeBytes > domain.MaxAttachmentBytes {
		return nil, attachmentUploadTicket{}, &domain.ValidationError{Field: "sizeBytes", Message: "размер файла должен быть от 1 байта до 10 МБ"}
	}
	car, err := a.attachmentStore(ctx, &in.CarID, tool)
	if err != nil {
		return nil, attachmentUploadTicket{}, err
	}
	tokenDigest, ok := ctx.Value(tokenDigestKey{}).([sha256.Size]byte)
	if !ok {
		return nil, attachmentUploadTicket{}, errors.New("authentication required")
	}
	secret := "cku_" + rand.Text() + rand.Text()
	ticketDigest := sha256.Sum256([]byte(secret))
	expires, err := car.PrepareMCPAttachment(ctx, tokenDigest[:], ticketDigest[:], key, store.MCPAttachmentUploadFile{
		Name: name, ContentType: contentType, SizeBytes: in.SizeBytes, SHA256: hash,
	}, time.Now())
	if err != nil {
		return nil, attachmentUploadTicket{}, mapWriteError(tool, err)
	}
	return nil, attachmentUploadTicket{
		UploadURL:   a.issuer + "/api/v1/mcp/attachments",
		UploadToken: secret,
		ExpiresAt:   expires.UTC().Format(time.RFC3339),
	}, nil
}

func (a *adapter) attachFile(ctx context.Context, _ *mcp.CallToolRequest, in attachFileInput) (*mcp.CallToolResult, writeReceipt, error) {
	const tool = "attach_file"
	key, err := mcpIdempotencyKey(tool, in.IdempotencyKey)
	if err != nil {
		return nil, writeReceipt{}, err
	}
	token := strings.TrimSpace(in.UploadToken)
	if !strings.HasPrefix(token, "cku_") || len(token) < 5 {
		return nil, writeReceipt{}, &domain.ValidationError{Field: "uploadToken", Message: "недействительный токен загрузки"}
	}
	digest := sha256.Sum256([]byte(token))
	targetType := strings.ToLower(strings.TrimSpace(in.TargetType))
	if in.TargetID <= 0 {
		return nil, writeReceipt{}, &domain.ValidationError{Field: "targetId", Message: "укажите положительный ID записи"}
	}
	car, err := a.attachmentStore(ctx, &in.CarID, tool)
	if err != nil {
		return nil, writeReceipt{}, err
	}
	var hash []byte
	if in.SHA256 != "" {
		hash, err = hex.DecodeString(in.SHA256)
		if err != nil || len(hash) != sha256.Size {
			return nil, writeReceipt{}, &domain.ValidationError{Field: "sha256", Message: "Укажите SHA-256 файла."}
		}
	}
	id, created, err := car.MCPAttachUploaded(ctx, digest[:], hash, targetType, in.TargetID, key, time.Now())
	if errors.Is(err, store.ErrNotFound) {
		return nil, writeReceipt{}, errors.New("upload ticket expired or target record not found")
	}
	if err != nil {
		return nil, writeReceipt{}, mapWriteError(tool, err)
	}
	return nil, writeReceipt{ID: id, Created: created}, nil
}

func (a *adapter) getAttachments(ctx context.Context, _ *mcp.CallToolRequest, in getAttachmentsInput) (*mcp.CallToolResult, attachmentList, error) {
	const tool = "get_attachments"
	if in.CarID <= 0 {
		return nil, attachmentList{}, &domain.ValidationError{Field: "carId", Message: "укажите положительный ID машины"}
	}
	car, err := a.attachmentStore(ctx, &in.CarID, tool)
	if err != nil {
		return nil, attachmentList{}, err
	}
	limit := 0
	if in.Limit != nil {
		limit = *in.Limit
	}
	rows, hasMore, err := car.MCPAttachmentList(ctx, store.MCPAttachmentFilter{
		ExpenseID: in.ExpenseID, ServiceLogID: in.ServiceLogID, WorkOrderID: in.WorkOrderID,
		DocumentID: in.DocumentID, IncludeDeleted: in.IncludeDeleted, Limit: limit,
	})
	if err != nil {
		return nil, attachmentList{}, readError(tool, err)
	}
	out := attachmentList{Items: make([]attachmentItem, 0, len(rows)), HasMore: hasMore}
	type pendingPreview struct {
		id     int64
		secret string
	}
	var pending []pendingPreview
	for _, row := range rows {
		out.Items = append(out.Items, attachmentItem{
			ID: row.ID, TargetType: row.TargetType, TargetID: row.TargetID,
			ExpenseID: row.ExpenseID, ServiceLogID: row.ServiceLogID,
			OriginalName: row.OriginalName, ContentType: row.ContentType,
			SizeBytes: row.SizeBytes, CreatedAt: row.CreatedAt, DeletedAt: row.DeletedAt,
		})
		if row.DeletedAt == nil && isAttachmentPreviewType(row.ContentType) {
			secret := "cap_" + rand.Text() + rand.Text()
			pending = append(pending, pendingPreview{id: row.ID, secret: secret})
		}
	}
	if len(pending) > 0 {
		digest, ok := ctx.Value(tokenDigestKey{}).([sha256.Size]byte)
		if ok {
			previews := make([]store.MCPAttachmentPreviewTicket, len(pending))
			for i, p := range pending {
				sum := sha256.Sum256([]byte(p.secret))
				previews[i] = store.MCPAttachmentPreviewTicket{AttachmentID: p.id, Digest: sum[:]}
			}
			if err := car.MCPCreateAttachmentPreviews(ctx, digest[:], previews, time.Now()); err == nil {
				urls := make(map[string]string, len(pending))
				for _, p := range pending {
					urls[strconv.FormatInt(p.id, 10)] = a.issuer + "/api/v1/mcp/attachments/preview/" + p.secret
				}
				return &mcp.CallToolResult{Meta: mcp.Meta{"attachmentPreviews": urls}}, out, nil
			}
		}
	}
	return nil, out, nil
}

func isAttachmentPreviewType(contentType string) bool {
	return contentType == "image/jpeg" || contentType == "image/png" || contentType == "image/webp"
}

func (a *adapter) deleteAttachment(ctx context.Context, _ *mcp.CallToolRequest, in attachmentTarget) (*mcp.CallToolResult, writeReceipt, error) {
	const tool = "delete_attachment"
	key, err := mcpIdempotencyKey(tool, in.IdempotencyKey)
	if err != nil {
		return nil, writeReceipt{}, err
	}
	car, err := a.attachmentStore(ctx, &in.CarID, tool)
	if err != nil {
		return nil, writeReceipt{}, err
	}
	id, created, err := car.MCPDeleteAttachment(ctx, in.AttachmentID, key)
	if err != nil {
		return nil, writeReceipt{}, mapWriteError(tool, err)
	}
	return nil, writeReceipt{ID: id, Created: created}, nil
}

func (a *adapter) restoreAttachment(ctx context.Context, _ *mcp.CallToolRequest, in attachmentTarget) (*mcp.CallToolResult, writeReceipt, error) {
	const tool = "restore_attachment"
	key, err := mcpIdempotencyKey(tool, in.IdempotencyKey)
	if err != nil {
		return nil, writeReceipt{}, err
	}
	car, err := a.attachmentStore(ctx, &in.CarID, tool)
	if err != nil {
		return nil, writeReceipt{}, err
	}
	id, created, err := car.MCPRestoreAttachment(ctx, in.AttachmentID, key)
	if err != nil {
		return nil, writeReceipt{}, mapWriteError(tool, err)
	}
	return nil, writeReceipt{ID: id, Created: created}, nil
}
