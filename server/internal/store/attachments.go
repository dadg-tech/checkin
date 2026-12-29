package store

import (
	"context"
	"database/sql"
	"errors"

	"checkin/server/internal/domain"
)

const attachmentColumns = "id, expense_id, service_log_id, file_path, original_name, content_type, size_bytes, created_at"

func scanAttachment(row scanner) (domain.Attachment, error) {
	var a domain.Attachment
	err := row.Scan(&a.ID, &a.ExpenseID, &a.ServiceLogID, &a.FilePath, &a.OriginalName, &a.ContentType, &a.SizeBytes, &a.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return a, err
}

func (s *AttachmentRepo) CreateAttachment(ctx context.Context, a domain.Attachment) (domain.Attachment, error) {
	saved, _, err := s.SaveAttachment(ctx, a, "", nil)
	return saved, err
}

// SaveAttachment returns created=false if the staged file is not needed. A
// deleted attachment must not come back when a delayed retry arrives.
func (s *AttachmentRepo) SaveAttachment(ctx context.Context, a domain.Attachment, key string, digest []byte) (domain.Attachment, bool, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.Attachment{}, false, err
	}
	defer tx.Rollback()

	if err := s.requireAttachmentTarget(ctx, tx, a); err != nil {
		return domain.Attachment{}, false, err
	}
	carID := s.scope.CarID
	if key == "" {
		a, err = s.createAttachment(ctx, tx, a)
	} else {
		request := []any{a.ExpenseID, a.ServiceLogID, a.OriginalName, digest}
		id, created, err := s.recordActionTx(ctx, tx, "http:attachment:"+key, request, func(tx *sql.Tx) (int64, error) {
			saved, err := s.createAttachment(ctx, tx, a)
			a = saved
			return saved.ID, err
		})
		if err != nil {
			return domain.Attachment{}, false, err
		}
		if !created {
			saved, err := scanAttachment(tx.QueryRowContext(ctx, "SELECT "+attachmentColumns+" FROM attachments WHERE car_id = ? AND id = ? AND deleted_at IS NULL", carID, id))
			if errors.Is(err, ErrNotFound) {
				return domain.Attachment{}, false, ErrIdempotencyConflict
			}
			return saved, false, err
		}
	}
	if err == nil {
		err = tx.Commit()
	}
	return a, err == nil, err
}

func (s *carCore) createAttachment(ctx context.Context, tx *sql.Tx, a domain.Attachment) (domain.Attachment, error) {
	carID := s.scope.CarID
	if (a.ExpenseID == nil && a.ServiceLogID == nil) || (a.ExpenseID != nil && a.ServiceLogID != nil) {
		return domain.Attachment{}, &domain.ValidationError{Field: "target", Message: "Укажите расход или запись истории работ."}
	}
	if a.ExpenseID != nil {
		if err := checkAttachmentTarget(ctx, tx, carID, "expenses", *a.ExpenseID); err != nil {
			return domain.Attachment{}, err
		}
	}
	if a.ServiceLogID != nil {
		if err := checkAttachmentTarget(ctx, tx, carID, "service_logs", *a.ServiceLogID); err != nil {
			return domain.Attachment{}, err
		}
	}

	if err := s.checkMediaQuota(ctx, tx, a.SizeBytes, 1, false); err != nil {
		return domain.Attachment{}, err
	}
	a.CreatedAt = domain.Timestamp()
	err := tx.QueryRowContext(ctx, `
		INSERT INTO attachments (car_id, expense_id, service_log_id, file_path, original_name, content_type, size_bytes, created_at, created_by_user_id)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		RETURNING id`,
		carID, a.ExpenseID, a.ServiceLogID, a.FilePath, a.OriginalName, a.ContentType, a.SizeBytes, a.CreatedAt, actorArg(ctx),
	).Scan(&a.ID)
	if err != nil {
		return domain.Attachment{}, err
	}
	return a, nil
}

func checkAttachmentTarget(ctx context.Context, db rowQuerier, carID domain.CarID, table string, id int64) error {
	var exists int
	err := db.QueryRowContext(ctx, "SELECT 1 FROM "+table+" WHERE car_id = ? AND id = ?", carID, id).Scan(&exists)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	return err
}

func (s *AttachmentRepo) Attachment(ctx context.Context, id int64) (domain.Attachment, error) {
	return scanAttachment(s.DB.QueryRowContext(ctx, "SELECT "+attachmentColumns+" FROM attachments WHERE car_id = ? AND id = ? AND deleted_at IS NULL", s.scope.CarID, id))
}

func (s *AttachmentRepo) AttachmentsForExpense(ctx context.Context, expenseID int64) ([]domain.Attachment, error) {
	if err := checkAttachmentTarget(ctx, s.DB, s.scope.CarID, "expenses", expenseID); err != nil {
		return nil, err
	}
	return s.listAttachments(ctx, "SELECT "+attachmentColumns+" FROM attachments WHERE car_id = ? AND expense_id = ? AND deleted_at IS NULL ORDER BY created_at DESC, id DESC", expenseID)
}

func (s *AttachmentRepo) AttachmentsForServiceLog(ctx context.Context, serviceLogID int64) ([]domain.Attachment, error) {
	if err := checkAttachmentTarget(ctx, s.DB, s.scope.CarID, "service_logs", serviceLogID); err != nil {
		return nil, err
	}
	return s.listAttachments(ctx, "SELECT "+attachmentColumns+" FROM attachments WHERE car_id = ? AND service_log_id = ? AND deleted_at IS NULL ORDER BY created_at DESC, id DESC", serviceLogID)
}

func (s *AttachmentRepo) listAttachments(ctx context.Context, query string, id int64) ([]domain.Attachment, error) {
	return queryItems(ctx, s.DB, scanAttachment, query, s.scope.CarID, id)
}

func (s *AttachmentRepo) DeleteAttachment(ctx context.Context, id int64) (string, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	path, err := s.deleteAttachment(ctx, tx, id)
	if err != nil {
		return "", err
	}
	return path, tx.Commit()
}

func (s *carCore) requireAttachmentTarget(ctx context.Context, tx *sql.Tx, a domain.Attachment) error {
	if a.ExpenseID != nil {
		return s.requirePaymentAuthor(ctx, tx, *a.ExpenseID)
	}
	if a.ServiceLogID != nil {
		return s.requireAuthor(ctx, tx, "service_logs", *a.ServiceLogID)
	}
	return &domain.ValidationError{Field: "target", Message: "Укажите расход или запись истории работ."}
}

func (s *carCore) deleteAttachment(ctx context.Context, db *sql.Tx, id int64) (string, error) {
	carID := s.scope.CarID
	if err := s.requireAuthor(ctx, db, "attachments", id); err != nil {
		return "", err
	}
	if s.scope.Role == string(domain.RoleEditor) {
		a, err := scanAttachment(db.QueryRowContext(ctx, "SELECT "+attachmentColumns+" FROM attachments WHERE car_id=? AND id=?", carID, id))
		if err != nil {
			return "", err
		}
		if err := s.requireAttachmentTarget(ctx, db, a); err != nil {
			return "", err
		}
	}
	if err := s.requireIncomingLinkAuthors(ctx, db, "attachment", id); err != nil {
		return "", err
	}
	var filePath string
	err := db.QueryRowContext(ctx, "DELETE FROM attachments WHERE car_id = ? AND id = ? RETURNING file_path", carID, id).Scan(&filePath)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	return filePath, err
}

// AllAttachmentFilePaths enumerates attachments for local backup verification.
func (s *GarageRepo) AllAttachmentFilePaths(ctx context.Context) ([]string, error) {
	return queryItemsInto(ctx, s.DB, scanFilePath, nil, "SELECT file_path FROM attachments")
}

func attachmentPathsTx(ctx context.Context, tx *sql.Tx, carID domain.CarID, column string, id int64) ([]string, error) {
	return queryItemsInto(ctx, tx, scanFilePath, nil, "SELECT file_path FROM attachments WHERE car_id = ? AND "+column+" = ?", carID, id)
}

func scanFilePath(row scanner) (string, error) {
	var path string
	err := row.Scan(&path)
	return path, err
}
