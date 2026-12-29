package store

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"checkin/server/internal/domain"
)

const (
	mcpAttachmentTicketTTL  = 5 * time.Minute
	mcpAttachmentPreviewTTL = 5 * time.Minute
)

type MCPAttachmentUploadFile struct {
	Name        string
	ContentType string
	SizeBytes   int64
	SHA256      []byte
}

type MCPAttachmentUploadGrant struct {
	TokenID      int64
	UserID       domain.UserID
	CarID        domain.CarID
	OriginalName string
	ContentType  string
	SizeBytes    int64
	FileHash     []byte
	Uploaded     bool
}

func validateMCPAttachmentFile(file MCPAttachmentUploadFile) error {
	file.Name = strings.TrimSpace(file.Name)
	if file.Name == "" || utf8.RuneCountInString(file.Name) > 120 || strings.ContainsRune(file.Name, 0) {
		return &domain.ValidationError{Field: "fileName", Message: "укажите имя файла до 120 символов"}
	}
	if !domain.ValidAttachmentContentType(file.ContentType) {
		return &domain.ValidationError{Field: "contentType", Message: "поддерживаются JPEG, PNG, WebP и PDF"}
	}
	if file.SizeBytes <= 0 || file.SizeBytes > domain.MaxAttachmentBytes {
		return &domain.ValidationError{Field: "sizeBytes", Message: "размер файла должен быть от 1 байта до 10 МБ"}
	}
	if len(file.SHA256) != sha256.Size {
		return &domain.ValidationError{Field: "sha256", Message: "ожидается SHA-256 из 64 шестнадцатеричных символов"}
	}
	return nil
}

func (s *MCPRepo) PrepareMCPAttachment(ctx context.Context, tokenDigest, ticketDigest []byte, key string, file MCPAttachmentUploadFile, now time.Time) (time.Time, error) {
	if key == "" {
		return time.Time{}, &domain.ValidationError{Field: "idempotencyKey", Message: "Укажите ключ запроса."}
	}
	if len(tokenDigest) != sha256.Size || len(ticketDigest) != sha256.Size {
		return time.Time{}, ErrNotFound
	}
	file.Name = strings.TrimSpace(file.Name)
	if err := validateMCPAttachmentFile(file); err != nil {
		return time.Time{}, err
	}
	requestHash, err := json.Marshal(file)
	if err != nil {
		return time.Time{}, err
	}
	sum := sha256.Sum256(requestHash)

	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return time.Time{}, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return time.Time{}, err
	}
	actor := s.scope.ActorID
	if actor == 0 {
		actor = s.scope.UserID
	}
	var tokenID int64
	err = tx.QueryRowContext(ctx, `SELECT id FROM mcp_tokens
		WHERE digest=? AND user_id=? AND expires_at>? AND (access_expires_at IS NULL OR access_expires_at>?)
		AND scopes & ? != 0`, tokenDigest, actor, now.Unix(), now.Unix(), MCPAttachments).Scan(&tokenID)
	if errors.Is(err, sql.ErrNoRows) {
		return time.Time{}, ErrNotFound
	}
	if err != nil {
		return time.Time{}, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM mcp_attachment_uploads WHERE expires_at <= ?`, now.Unix()); err != nil {
		return time.Time{}, err
	}

	var existingHash []byte
	err = tx.QueryRowContext(ctx, `SELECT request_hash FROM mcp_attachment_uploads
		WHERE token_id=? AND car_id=? AND request_key=?`, tokenID, s.scope.CarID, key).Scan(&existingHash)
	expires := now.Add(mcpAttachmentTicketTTL)
	switch {
	case err == nil:
		if !bytes.Equal(existingHash, sum[:]) {
			return time.Time{}, ErrIdempotencyConflict
		}
		if _, err := tx.ExecContext(ctx, `UPDATE mcp_attachment_uploads SET digest=?, expires_at=?
			WHERE token_id=? AND car_id=? AND request_key=?`, ticketDigest, expires.Unix(), tokenID, s.scope.CarID, key); err != nil {
			return time.Time{}, err
		}
	case errors.Is(err, sql.ErrNoRows):
		_, err = tx.ExecContext(ctx, `INSERT INTO mcp_attachment_uploads(
			digest, token_id, car_id, request_key, request_hash, original_name, declared_content_type,
			declared_size_bytes, file_hash, expires_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			ticketDigest, tokenID, s.scope.CarID, key, sum[:], file.Name, file.ContentType,
			file.SizeBytes, file.SHA256, expires.Unix())
		if err != nil {
			return time.Time{}, err
		}
	default:
		return time.Time{}, err
	}
	if err := tx.Commit(); err != nil {
		return time.Time{}, err
	}
	return expires, nil
}

func (s *IntegrationRepo) MCPAttachmentUploadGrant(ctx context.Context, ticketDigest []byte, now time.Time) (MCPAttachmentUploadGrant, error) {
	var g MCPAttachmentUploadGrant
	if len(ticketDigest) != sha256.Size {
		return g, ErrNotFound
	}
	err := s.DB.QueryRowContext(ctx, `SELECT t.id, t.user_id, p.car_id, p.original_name,
		p.declared_content_type, p.declared_size_bytes, p.file_hash, p.uploaded_path IS NOT NULL
		FROM mcp_attachment_uploads p
		JOIN mcp_tokens t ON t.id=p.token_id
		JOIN cars c ON c.id=p.car_id
		WHERE p.digest=? AND p.expires_at>? AND t.expires_at>?
		AND (t.access_expires_at IS NULL OR t.access_expires_at>?)
		AND t.scopes & ? != 0 AND c.archived_at IS NULL
		AND (c.user_id=t.user_id OR EXISTS (
			SELECT 1 FROM car_members m WHERE m.car_id=c.id AND m.member_user_id=t.user_id AND m.revoked_at IS NULL
		))`, ticketDigest, now.Unix(), now.Unix(), now.Unix(), MCPAttachments).
		Scan(&g.TokenID, &g.UserID, &g.CarID, &g.OriginalName, &g.ContentType, &g.SizeBytes, &g.FileHash, &g.Uploaded)
	if errors.Is(err, sql.ErrNoRows) {
		return MCPAttachmentUploadGrant{}, ErrNotFound
	}
	return g, err
}

func (s *MCPRepo) FinishMCPAttachmentUpload(ctx context.Context, ticketDigest, fileHash []byte, path, contentType string, sizeBytes int64, now time.Time) (bool, error) {
	if len(ticketDigest) != sha256.Size || len(fileHash) != sha256.Size ||
		!domain.ValidAttachmentContentType(contentType) || sizeBytes <= 0 || sizeBytes > domain.MaxAttachmentBytes ||
		!strings.HasPrefix(path, "users/") {
		return false, ErrNotFound
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return false, err
	}
	actor := s.scope.ActorID
	if actor == 0 {
		actor = s.scope.UserID
	}
	res, err := tx.ExecContext(ctx, `UPDATE mcp_attachment_uploads
		SET uploaded_path=?, uploaded_content_type=?, uploaded_size_bytes=?, uploaded_at=?
		WHERE digest=? AND car_id=? AND file_hash=? AND expires_at>? AND uploaded_path IS NULL
		AND token_id IN (SELECT id FROM mcp_tokens WHERE user_id=? AND expires_at>?
			AND (access_expires_at IS NULL OR access_expires_at>?) AND scopes & ? != 0)`,
		path, contentType, sizeBytes, now.Unix(), ticketDigest, s.scope.CarID, fileHash, now.Unix(),
		actor, now.Unix(), now.Unix(), MCPAttachments)
	if err != nil {
		return false, err
	}
	if n, err := res.RowsAffected(); err != nil {
		return false, err
	} else if n == 1 {
		if err := s.checkMediaQuota(ctx, tx, sizeBytes, 1, false); err != nil {
			return false, err
		}
		if err := tx.Commit(); err != nil {
			return false, err
		}
		return true, nil
	}
	var uploaded bool
	err = tx.QueryRowContext(ctx, `SELECT EXISTS (
		SELECT 1 FROM mcp_attachment_uploads p JOIN mcp_tokens t ON t.id=p.token_id
		WHERE p.digest=? AND p.car_id=? AND p.file_hash=? AND p.expires_at>?
		AND p.uploaded_path IS NOT NULL AND t.user_id=? AND t.expires_at>?
		AND (t.access_expires_at IS NULL OR t.access_expires_at>?) AND t.scopes & ? != 0)`,
		ticketDigest, s.scope.CarID, fileHash, now.Unix(), actor, now.Unix(), now.Unix(), MCPAttachments).Scan(&uploaded)
	if err != nil {
		return false, err
	}
	if !uploaded {
		return false, ErrNotFound
	}
	return false, nil
}

func (s *MCPRepo) MCPAttachUploaded(ctx context.Context, ticketDigest, fileHash []byte, targetType string, targetID int64, key string, now time.Time) (int64, bool, error) {
	targetType = strings.ToLower(strings.TrimSpace(targetType))
	if key == "" {
		return 0, false, &domain.ValidationError{Field: "idempotencyKey", Message: "Укажите ключ запроса."}
	}
	if len(ticketDigest) != sha256.Size {
		return 0, false, &domain.ValidationError{Field: "uploadToken", Message: "недействительный токен загрузки"}
	}
	if targetID <= 0 {
		return 0, false, &domain.ValidationError{Field: "targetId", Message: "укажите положительный ID записи"}
	}
	switch targetType {
	case "expense", "service_log", "work_order", "document":
	default:
		return 0, false, &domain.ValidationError{Field: "targetType", Message: "используйте expense, service_log, work_order или document"}
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return 0, false, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return 0, false, err
	}
	actor := s.scope.ActorID
	if actor == 0 {
		actor = s.scope.UserID
	}
	input := []any{actor, targetType, targetID, ticketDigest}
	if fileHash != nil {
		input = []any{actor, targetType, targetID, "sha256", fileHash}
	}
	id, created, err := s.recordActionTx(ctx, tx, key, input, func(tx *sql.Tx) (int64, error) {
		var name, path, contentType string
		var expected []byte
		var size int64
		err := tx.QueryRowContext(ctx, `SELECT p.file_hash, p.original_name, p.uploaded_path, p.uploaded_content_type, p.uploaded_size_bytes
			FROM mcp_attachment_uploads p JOIN mcp_tokens t ON t.id=p.token_id
			WHERE p.digest=? AND p.car_id=? AND p.expires_at>? AND p.uploaded_path IS NOT NULL
			AND t.user_id=? AND t.expires_at>? AND (t.access_expires_at IS NULL OR t.access_expires_at>?)
			AND t.scopes & ? != 0`, ticketDigest, s.scope.CarID, now.Unix(), actor, now.Unix(), now.Unix(), MCPAttachments).
			Scan(&expected, &name, &path, &contentType, &size)
		if errors.Is(err, sql.ErrNoRows) {
			return 0, ErrNotFound
		}
		if err != nil {
			return 0, err
		}
		if fileHash != nil && !bytes.Equal(fileHash, expected) {
			return 0, ErrIdempotencyConflict
		}
		attachment := domain.Attachment{
			FilePath: path, OriginalName: name, ContentType: contentType, SizeBytes: size,
		}
		carID := s.scope.CarID
		switch targetType {
		case "expense":
			if err := checkAttachmentTarget(ctx, tx, carID, "expenses", targetID); err != nil {
				return 0, err
			}
			attachment.ExpenseID = &targetID
		case "service_log":
			if err := checkAttachmentTarget(ctx, tx, carID, "service_logs", targetID); err != nil {
				return 0, err
			}
			attachment.ServiceLogID = &targetID
		case "document":
			var kind string
			err := tx.QueryRowContext(ctx, `SELECT kind FROM service_logs WHERE car_id=? AND id=?`, carID, targetID).Scan(&kind)
			if errors.Is(err, sql.ErrNoRows) {
				return 0, ErrNotFound
			}
			if err != nil {
				return 0, err
			}
			if kind != string(domain.LogDocument) {
				return 0, &domain.ValidationError{Field: "targetId", Message: "запись должна быть документом"}
			}
			attachment.ServiceLogID = &targetID
		case "work_order":
			var exists int
			err := tx.QueryRowContext(ctx, `SELECT 1 FROM work_orders WHERE car_id=? AND expense_id=?`, carID, targetID).Scan(&exists)
			if errors.Is(err, sql.ErrNoRows) {
				return 0, ErrNotFound
			}
			if err != nil {
				return 0, err
			}
			if s.scope.Role == string(domain.RoleEditor) {
				var author int64
				if err := tx.QueryRowContext(ctx, `SELECT COALESCE(created_by_user_id, (SELECT user_id FROM cars WHERE id=?))
					FROM work_orders WHERE car_id=? AND expense_id=?`, carID, carID, targetID).Scan(&author); err != nil {
					return 0, err
				}
				if domain.UserID(author) != s.scope.ActorID {
					return 0, ErrRecordForbidden
				}
			}
			attachment.ExpenseID = &targetID
		}
		if err := s.requireAttachmentTarget(ctx, tx, attachment); err != nil {
			return 0, err
		}
		saved, err := s.createAttachment(ctx, tx, attachment)
		if err != nil {
			return 0, err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM mcp_attachment_uploads WHERE digest=?`, ticketDigest); err != nil {
			return 0, err
		}
		return saved.ID, nil
	})
	if err != nil || !created {
		return id, false, err
	}
	if err := tx.Commit(); err != nil {
		return 0, false, err
	}
	return id, true, nil
}

func (s *MCPRepo) MCPDeleteAttachment(ctx context.Context, id int64, key string) (int64, bool, error) {
	return s.mcpAttachmentDeleteState(ctx, id, key, true)
}

func (s *MCPRepo) MCPRestoreAttachment(ctx context.Context, id int64, key string) (int64, bool, error) {
	return s.mcpAttachmentDeleteState(ctx, id, key, false)
}

func (s *carCore) mcpAttachmentDeleteState(ctx context.Context, id int64, key string, deleting bool) (int64, bool, error) {
	if key == "" {
		return 0, false, &domain.ValidationError{Field: "idempotencyKey", Message: "Укажите ключ запроса."}
	}
	if id <= 0 {
		return 0, false, &domain.ValidationError{Field: "attachmentId", Message: "укажите положительный ID вложения"}
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return 0, false, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return 0, false, err
	}
	action := "restore"
	if deleting {
		action = "delete"
	}
	actor := s.scope.ActorID
	if actor == 0 {
		actor = s.scope.UserID
	}
	resultID, created, err := s.recordActionTx(ctx, tx, key, []any{actor, action, id}, func(tx *sql.Tx) (int64, error) {
		if err := s.requireAuthor(ctx, tx, "attachments", id); err != nil {
			return 0, err
		}
		att, err := scanAttachment(tx.QueryRowContext(ctx, `SELECT `+attachmentColumns+`
			FROM attachments WHERE car_id=? AND id=?`, s.scope.CarID, id))
		if err != nil {
			return 0, err
		}
		if deleting {
			if err := s.requireAttachmentTarget(ctx, tx, att); err != nil {
				return 0, err
			}
			var linked bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM expense_links
				WHERE car_id = ? AND target_type = 'attachment' AND target_id = ?)`, s.scope.CarID, id).Scan(&linked); err != nil {
				return 0, err
			}
			if linked {
				return 0, &domain.ValidationError{Field: "attachmentId", Message: "Сначала удалите связь с расходом."}
			}
			res, err := tx.ExecContext(ctx, `UPDATE attachments SET deleted_at=?, deleted_by_user_id=?
				WHERE car_id=? AND id=? AND deleted_at IS NULL`,
				domain.Timestamp(), actorArg(ctx), s.scope.CarID, id)
			if err != nil {
				return 0, err
			}
			if n, err := res.RowsAffected(); err != nil {
				return 0, err
			} else if n != 1 {
				return 0, &domain.ValidationError{Field: "attachmentId", Message: "вложение уже удалено"}
			}
			return id, nil
		}
		if err := s.requireAttachmentTarget(ctx, tx, att); err != nil {
			return 0, err
		}
		if att.ExpenseID != nil {
			if err := checkAttachmentTarget(ctx, tx, s.scope.CarID, "expenses", *att.ExpenseID); err != nil {
				return 0, err
			}
		}
		if att.ServiceLogID != nil {
			if err := checkAttachmentTarget(ctx, tx, s.scope.CarID, "service_logs", *att.ServiceLogID); err != nil {
				return 0, err
			}
		}
		res, err := tx.ExecContext(ctx, `UPDATE attachments SET deleted_at=NULL, deleted_by_user_id=NULL
			WHERE car_id=? AND id=? AND deleted_at IS NOT NULL`, s.scope.CarID, id)
		if err != nil {
			return 0, err
		}
		if n, err := res.RowsAffected(); err != nil {
			return 0, err
		} else if n != 1 {
			return 0, &domain.ValidationError{Field: "attachmentId", Message: "вложение не удалено"}
		}
		if err := s.checkMediaQuota(ctx, tx, 0, 0, false); err != nil {
			return 0, err
		}
		return id, nil
	})
	if err != nil || !created {
		return resultID, false, err
	}
	if err := tx.Commit(); err != nil {
		return 0, false, err
	}
	return resultID, true, nil
}

type MCPAttachmentFilter struct {
	ExpenseID      *int64
	ServiceLogID   *int64
	WorkOrderID    *int64
	DocumentID     *int64
	IncludeDeleted bool
	Limit          int
}

type MCPAttachmentRow struct {
	ID           int64
	TargetType   string
	TargetID     int64
	ExpenseID    *int64
	ServiceLogID *int64
	OriginalName string
	ContentType  string
	SizeBytes    int64
	CreatedAt    string
	DeletedAt    *string
}

func (s *MCPRepo) MCPAttachmentList(ctx context.Context, f MCPAttachmentFilter) ([]MCPAttachmentRow, bool, error) {
	limit := f.Limit
	if limit == 0 {
		limit = 50
	}
	if limit < 1 || limit > 100 {
		return nil, false, &domain.ValidationError{Field: "limit", Message: "укажите значение от 1 до 100"}
	}
	filters := 0
	for field, id := range map[string]*int64{
		"expenseId": f.ExpenseID, "serviceLogId": f.ServiceLogID, "workOrderId": f.WorkOrderID, "documentId": f.DocumentID,
	} {
		if id != nil {
			filters++
			if *id <= 0 {
				return nil, false, &domain.ValidationError{Field: field, Message: "укажите положительный ID"}
			}
		}
	}
	if filters > 1 {
		return nil, false, &domain.ValidationError{Field: "target", Message: "укажите только один фильтр вложений"}
	}
	carID := s.scope.CarID
	switch {
	case f.ExpenseID != nil:
		if err := checkAttachmentTarget(ctx, s.DB, carID, "expenses", *f.ExpenseID); err != nil {
			return nil, false, err
		}
	case f.ServiceLogID != nil:
		if err := checkAttachmentTarget(ctx, s.DB, carID, "service_logs", *f.ServiceLogID); err != nil {
			return nil, false, err
		}
	case f.WorkOrderID != nil:
		var exists int
		err := s.DB.QueryRowContext(ctx, `SELECT 1 FROM work_orders WHERE car_id=? AND expense_id=?`, carID, *f.WorkOrderID).Scan(&exists)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, false, ErrNotFound
		}
		if err != nil {
			return nil, false, err
		}
	case f.DocumentID != nil:
		var kind string
		err := s.DB.QueryRowContext(ctx, `SELECT kind FROM service_logs WHERE car_id=? AND id=?`, carID, *f.DocumentID).Scan(&kind)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, false, ErrNotFound
		}
		if err != nil {
			return nil, false, err
		}
		if kind != string(domain.LogDocument) {
			return nil, false, &domain.ValidationError{Field: "documentId", Message: "запись должна быть документом"}
		}
	}

	query := `SELECT a.id, a.expense_id, a.service_log_id, a.original_name, a.content_type, a.size_bytes, a.created_at, a.deleted_at,
		CASE WHEN a.service_log_id IS NOT NULL THEN CASE WHEN sl.kind='document' THEN 'document' ELSE 'service_log' END
		     WHEN EXISTS (SELECT 1 FROM work_orders w WHERE w.car_id=a.car_id AND w.expense_id=a.expense_id) THEN 'work_order'
		     ELSE 'expense' END,
		CASE WHEN a.service_log_id IS NOT NULL THEN a.service_log_id ELSE a.expense_id END
		FROM attachments a
		LEFT JOIN service_logs sl ON sl.car_id=a.car_id AND sl.id=a.service_log_id
		WHERE a.car_id=?`
	args := []any{carID}
	switch {
	case f.ExpenseID != nil:
		query += " AND a.expense_id=?"
		args = append(args, *f.ExpenseID)
	case f.ServiceLogID != nil:
		query += " AND a.service_log_id=?"
		args = append(args, *f.ServiceLogID)
	case f.WorkOrderID != nil:
		query += " AND a.expense_id=?"
		args = append(args, *f.WorkOrderID)
	case f.DocumentID != nil:
		query += " AND a.service_log_id=?"
		args = append(args, *f.DocumentID)
	}
	if !f.IncludeDeleted {
		query += " AND a.deleted_at IS NULL"
	}
	query += " ORDER BY a.created_at DESC, a.id DESC LIMIT ?"
	args = append(args, limit+1)
	rows, err := s.DB.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()
	items := make([]MCPAttachmentRow, 0)
	hasMore := false
	for rows.Next() {
		if len(items) == limit {
			hasMore = true
			break
		}
		var item MCPAttachmentRow
		var expenseID, serviceLogID sql.NullInt64
		var deletedAt sql.NullString
		if err := rows.Scan(&item.ID, &expenseID, &serviceLogID, &item.OriginalName, &item.ContentType,
			&item.SizeBytes, &item.CreatedAt, &deletedAt, &item.TargetType, &item.TargetID); err != nil {
			return nil, false, err
		}
		if expenseID.Valid {
			v := expenseID.Int64
			item.ExpenseID = &v
		}
		if serviceLogID.Valid {
			v := serviceLogID.Int64
			item.ServiceLogID = &v
		}
		if deletedAt.Valid {
			v := deletedAt.String
			item.DeletedAt = &v
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, false, err
	}
	return items, hasMore, nil
}

type MCPAttachmentPreviewTicket struct {
	AttachmentID int64
	Digest       []byte
}

func (s *MCPRepo) MCPCreateAttachmentPreviews(ctx context.Context, tokenDigest []byte, items []MCPAttachmentPreviewTicket, now time.Time) error {
	if len(tokenDigest) != sha256.Size || len(items) == 0 || len(items) > 100 {
		return &domain.ValidationError{Field: "attachments", Message: "не удалось подготовить просмотр"}
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	actor := s.scope.ActorID
	if actor == 0 {
		actor = s.scope.UserID
	}
	var tokenID int64
	err = tx.QueryRowContext(ctx, `SELECT id FROM mcp_tokens
		WHERE digest=? AND user_id=? AND expires_at>? AND (access_expires_at IS NULL OR access_expires_at>?)
		AND scopes & ? != 0`, tokenDigest, actor, now.Unix(), now.Unix(), MCPAttachments).Scan(&tokenID)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM mcp_attachment_previews WHERE expires_at <= ?`, now.Unix()); err != nil {
		return err
	}
	for _, item := range items {
		if item.AttachmentID <= 0 || len(item.Digest) != sha256.Size {
			return &domain.ValidationError{Field: "attachments", Message: "не удалось подготовить просмотр"}
		}
		var one int
		err := tx.QueryRowContext(ctx, `SELECT 1 FROM attachments WHERE car_id=? AND id=? AND deleted_at IS NULL`,
			s.scope.CarID, item.AttachmentID).Scan(&one)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO mcp_attachment_previews(digest, token_id, car_id, attachment_id, expires_at)
			VALUES (?, ?, ?, ?, ?)
			ON CONFLICT (digest) DO UPDATE SET token_id = excluded.token_id, car_id = excluded.car_id, attachment_id = excluded.attachment_id, expires_at = excluded.expires_at`,
			item.Digest, tokenID, s.scope.CarID, item.AttachmentID, now.Add(mcpAttachmentPreviewTTL).Unix()); err != nil {
			return err
		}
	}
	return tx.Commit()
}

type MCPAttachmentPreviewFile struct {
	OwnerID      domain.UserID
	CarID        domain.CarID
	AttachmentID int64
	FilePath     string
	ContentType  string
}

func (s *IntegrationRepo) MCPAttachmentPreview(ctx context.Context, digest []byte, now time.Time) (MCPAttachmentPreviewFile, error) {
	var f MCPAttachmentPreviewFile
	if len(digest) != sha256.Size {
		return f, ErrNotFound
	}
	err := s.DB.QueryRowContext(ctx, `SELECT c.user_id, a.car_id, a.id, a.file_path, a.content_type
		FROM mcp_attachment_previews p
		JOIN mcp_tokens t ON t.id=p.token_id
		JOIN attachments a ON a.car_id=p.car_id AND a.id=p.attachment_id
		JOIN cars c ON c.id=a.car_id
		WHERE p.digest=? AND p.expires_at>? AND t.expires_at>?
		AND (t.access_expires_at IS NULL OR t.access_expires_at>?)
		AND t.scopes & ? != 0 AND a.deleted_at IS NULL AND c.archived_at IS NULL
		AND (c.user_id=t.user_id OR EXISTS (
			SELECT 1 FROM car_members m WHERE m.car_id=c.id AND m.member_user_id=t.user_id AND m.revoked_at IS NULL
		))`, digest, now.Unix(), now.Unix(), now.Unix(), MCPAttachments).
		Scan(&f.OwnerID, &f.CarID, &f.AttachmentID, &f.FilePath, &f.ContentType)
	if errors.Is(err, sql.ErrNoRows) {
		return f, ErrNotFound
	}
	return f, err
}
