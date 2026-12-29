package store

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"path"
	"strings"

	"checkin/server/internal/domain"
)

const symptomColumns = `id, recorded_date, odometer_km, note, COALESCE(file_path, ''), COALESCE(content_type, ''), file_digest, ambient_temp_c, driving_conditions_json`

func scanSymptom(row scanner) (domain.Symptom, error) {
	var entry domain.Symptom
	var fileDigest []byte
	var drivingJSON string
	err := row.Scan(&entry.ID, &entry.Date, &entry.OdometerKm, &entry.Note, &entry.FilePath, &entry.ContentType, &fileDigest, &entry.AmbientTempC, &drivingJSON)
	if len(fileDigest) > 0 {
		entry.FileDigest = fileDigest
	}
	if errors.Is(err, sql.ErrNoRows) {
		return entry, ErrNotFound
	}
	if err != nil {
		return entry, err
	}
	entry.DrivingConditions = []domain.DrivingCondition{}
	if strings.TrimSpace(drivingJSON) != "" {
		if err := json.Unmarshal([]byte(drivingJSON), &entry.DrivingConditions); err != nil {
			return entry, err
		}
		if entry.DrivingConditions == nil {
			entry.DrivingConditions = []domain.DrivingCondition{}
		}
	}
	return entry, nil
}

func symptomDrivingJSON(conditions []domain.DrivingCondition) string {
	if len(conditions) == 0 {
		return "[]"
	}
	encoded, err := json.Marshal(conditions)
	if err != nil {
		return "[]"
	}
	return string(encoded)
}

func (s *SymptomRepo) Symptoms(ctx context.Context) ([]domain.Symptom, error) {
	return queryItems(ctx, s.DB, scanSymptom, "SELECT "+symptomColumns+" FROM symptoms WHERE car_id = ? ORDER BY recorded_date DESC, id DESC", s.scope.CarID)
}

func (s *SymptomRepo) Symptom(ctx context.Context, id int64) (domain.Symptom, error) {
	return symptomByID(ctx, s.DB, s.scope.CarID, id)
}

func symptomByID(ctx context.Context, db rowQuerier, carID domain.CarID, id int64) (domain.Symptom, error) {
	return scanSymptom(db.QueryRowContext(ctx, "SELECT "+symptomColumns+" FROM symptoms WHERE car_id = ? AND id = ?", carID, id))
}

type SymptomPatch struct {
	Note                 *string
	Date                 *string
	OdometerKm           *int64
	SetOdometerKm        bool
	AmbientTempC         *int
	SetAmbientTempC      bool
	DrivingConditions    []domain.DrivingCondition
	SetDrivingConditions bool
}

func (s *SymptomRepo) UpdateSymptom(ctx context.Context, id int64, patch SymptomPatch) (domain.Symptom, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.Symptom{}, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.Symptom{}, err
	}
	entry, err := symptomByID(ctx, tx, s.scope.CarID, id)
	if err != nil {
		return domain.Symptom{}, err
	}
	if patch.Note != nil {
		entry.Note = strings.TrimSpace(*patch.Note)
	}
	if patch.Date != nil {
		entry.Date = strings.TrimSpace(*patch.Date)
	}
	if patch.SetOdometerKm {
		entry.OdometerKm = patch.OdometerKm
	}
	if patch.SetAmbientTempC {
		entry.AmbientTempC = patch.AmbientTempC
	}
	if patch.SetDrivingConditions {
		entry.DrivingConditions = patch.DrivingConditions
		if entry.DrivingConditions == nil {
			entry.DrivingConditions = []domain.DrivingCondition{}
		}
	}
	if err := domain.ValidateSymptom(entry); err != nil {
		return domain.Symptom{}, err
	}
	saved, err := scanSymptom(tx.QueryRowContext(ctx, `
		UPDATE symptoms
		SET recorded_date = ?, odometer_km = ?, note = ?, ambient_temp_c = ?, driving_conditions_json = ?
		WHERE car_id = ? AND id = ?
		RETURNING `+symptomColumns,
		entry.Date, entry.OdometerKm, entry.Note, entry.AmbientTempC, symptomDrivingJSON(entry.DrivingConditions),
		s.scope.CarID, id))
	if err != nil {
		return domain.Symptom{}, err
	}
	if err := tx.Commit(); err != nil {
		return domain.Symptom{}, err
	}
	return saved, nil
}

func (s *SymptomRepo) DeleteSymptom(ctx context.Context, id int64) (string, error) {
	var file string
	err := s.DB.QueryRowContext(ctx, "DELETE FROM symptoms WHERE car_id = ? AND id = ? RETURNING COALESCE(file_path, '')", s.scope.CarID, id).Scan(&file)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return file, err
}

// DeleteSymptomMedia deletes a symptom and returns every stored file that must
// be removed from the upload store, including child attachments.
func (s *SymptomRepo) DeleteSymptomMedia(ctx context.Context, id int64) ([]string, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return nil, err
	}
	var legacy string
	err = tx.QueryRowContext(ctx, "SELECT COALESCE(file_path, '') FROM symptoms WHERE car_id = ? AND id = ?", s.scope.CarID, id).Scan(&legacy)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	paths := make([]string, 0, 2)
	if legacy != "" {
		paths = append(paths, legacy)
	}
	attachments, err := queryItemsInto(ctx, tx, scanFilePath, nil, "SELECT file_path FROM symptom_attachments WHERE car_id = ? AND symptom_id = ?", s.scope.CarID, id)
	if err != nil {
		return nil, err
	}
	paths = append(paths, attachments...)
	if _, err = tx.ExecContext(ctx, "DELETE FROM symptoms WHERE car_id = ? AND id = ?", s.scope.CarID, id); err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	return paths, nil
}

func (s *carCore) insertSymptom(ctx context.Context, tx *sql.Tx, entry domain.Symptom, key string, size ...int64) (domain.Symptom, bool, error) {
	entry.Note = strings.TrimSpace(entry.Note)
	if err := domain.ValidateSymptom(entry); err != nil {
		return domain.Symptom{}, false, err
	}
	if entry.FilePath != "" && (path.Dir(entry.FilePath) != fmt.Sprintf("users/%d/cars/%d/symptoms", s.scope.UserID, s.scope.CarID) ||
		path.Clean(entry.FilePath) != entry.FilePath) {
		return domain.Symptom{}, false, ErrNotFound
	}
	var sizeBytes *int64
	if len(size) > 0 && size[0] > 0 && entry.FilePath != "" {
		sizeBytes = &size[0]
	}
	drivingJSON := symptomDrivingJSON(entry.DrivingConditions)
	saved, err := scanSymptom(tx.QueryRowContext(ctx, `
		INSERT INTO symptoms (car_id, recorded_date, odometer_km, note, file_path, content_type, file_digest, ambient_temp_c, driving_conditions_json, idempotency_key, file_size_bytes)
		SELECT id, ?, ?, ?, NULLIF(?, ''), NULLIF(?, ''), ?, ?, ?, NULLIF(?, ''), ?
		FROM cars WHERE id = ? AND user_id = ?
		ON CONFLICT (car_id, idempotency_key) DO NOTHING
		RETURNING `+symptomColumns, entry.Date, entry.OdometerKm, entry.Note, entry.FilePath, entry.ContentType, entry.FileDigest,
		entry.AmbientTempC, drivingJSON, key, sizeBytes, s.scope.CarID, s.scope.UserID))
	if errors.Is(err, ErrNotFound) && key != "" {
		// A retry can cross midnight or follow a mileage update. Only the
		// sender's original note, recording and context identify the request.
		saved, err = scanSymptom(tx.QueryRowContext(ctx, `SELECT `+symptomColumns+` FROM symptoms
			WHERE car_id = ? AND idempotency_key = ? AND note = ? AND content_type IS NOT DISTINCT FROM NULLIF(?, '') AND file_digest IS NOT DISTINCT FROM ?
			  AND ambient_temp_c IS NOT DISTINCT FROM ? AND driving_conditions_json = ?`,
			s.scope.CarID, key, entry.Note, entry.ContentType, entry.FileDigest, entry.AmbientTempC, drivingJSON))
		if errors.Is(err, ErrNotFound) {
			return domain.Symptom{}, false, ErrIdempotencyConflict
		}
		return saved, false, err
	}
	if err == nil && entry.FilePath != "" {
		// A newly inserted row is already included in the quota total.
		err = s.checkMediaQuota(ctx, tx, 0, 0, false)
		if err != nil {
			return domain.Symptom{}, false, err
		}
	}
	return saved, err == nil, err
}

func (s *SymptomRepo) CreateSymptom(ctx context.Context, entry domain.Symptom, key string, zones ...domain.ServiceZone) (domain.Symptom, bool, error) {
	return s.createSymptom(ctx, entry, key, nil, 0, zones...)
}

func (s *SymptomRepo) CreateSymptomWithReceipt(ctx context.Context, entry domain.Symptom, key string, requestHash [32]byte, size int64, zones ...domain.ServiceZone) (domain.Symptom, bool, error) {
	return s.createSymptom(ctx, entry, key, &requestHash, size, zones...)
}

func (s *SymptomRepo) createSymptom(ctx context.Context, entry domain.Symptom, key string, requestHash *[32]byte, size int64, zones ...domain.ServiceZone) (domain.Symptom, bool, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.Symptom{}, false, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.Symptom{}, false, err
	}
	if requestHash != nil && key != "" {
		receipt, found, err := s.lookupIdempotencyReceipt(ctx, tx, IdempotencySymptomCreate, key, *requestHash)
		if err != nil {
			return domain.Symptom{}, false, err
		}
		if found {
			saved, err := symptomByID(ctx, tx, s.scope.CarID, receipt.RecordID)
			return saved, false, err
		}
		existing, err := scanSymptom(tx.QueryRowContext(ctx, "SELECT "+symptomColumns+" FROM symptoms WHERE car_id = ? AND idempotency_key = ?", s.scope.CarID, key))
		if err == nil {
			if existing.Note != strings.TrimSpace(entry.Note) || !sameSymptomMedia(existing, entry) || !sameSymptomContext(existing, entry) {
				return domain.Symptom{}, false, ErrIdempotencyConflict
			}
			if err = s.saveIdempotencyReceipt(ctx, tx, IdempotencySymptomCreate, key, *requestHash, existing.ID, false); err != nil {
				return domain.Symptom{}, false, err
			}
			if err = tx.Commit(); err != nil {
				return domain.Symptom{}, false, err
			}
			return existing, false, nil
		}
		if !errors.Is(err, ErrNotFound) {
			return domain.Symptom{}, false, err
		}
	}
	// Web entries use the submitted odometer when provided, otherwise the
	// current car mileage. The bot captures mileage when the message arrives.
	if entry.OdometerKm == nil {
		if err := tx.QueryRowContext(ctx, "SELECT NULLIF(odometer_km, 0) FROM cars WHERE id = ?", s.scope.CarID).Scan(&entry.OdometerKm); err != nil {
			return domain.Symptom{}, false, err
		}
	}
	saved, created, err := s.insertSymptom(ctx, tx, entry, key, size)
	if err != nil {
		return domain.Symptom{}, false, err
	}
	if !created {
		if requestHash != nil && key != "" {
			_, found, err := s.lookupIdempotencyReceipt(ctx, tx, IdempotencySymptomCreate, key, *requestHash)
			if err != nil {
				return domain.Symptom{}, false, err
			}
			if !found {
				if err = s.saveIdempotencyReceipt(ctx, tx, IdempotencySymptomCreate, key, *requestHash, saved.ID, false); err != nil {
					return domain.Symptom{}, false, err
				}
				if err = tx.Commit(); err != nil {
					return domain.Symptom{}, false, err
				}
			}
		}
		return saved, false, nil
	}
	if len(zones) > 0 {
		if err = setServiceZones(ctx, tx, s.isPG(), s.scope.CarID, "symptom", saved.ID, zones); err != nil {
			return domain.Symptom{}, false, err
		}
	}
	if requestHash != nil && key != "" {
		if err = s.saveIdempotencyReceipt(ctx, tx, IdempotencySymptomCreate, key, *requestHash, saved.ID, true); err != nil {
			return domain.Symptom{}, false, err
		}
	}
	err = tx.Commit()
	return saved, err == nil, err
}

func sameSymptomMedia(a, b domain.Symptom) bool {
	// Older uploads kept the input image type. Sanitizing can change it.
	sameType := a.ContentType == b.ContentType ||
		strings.HasPrefix(a.ContentType, "image/") && strings.HasPrefix(b.ContentType, "image/")
	return sameType && bytes.Equal(a.FileDigest, b.FileDigest)
}

func sameSymptomContext(a, b domain.Symptom) bool {
	if (a.AmbientTempC == nil) != (b.AmbientTempC == nil) {
		return false
	}
	if a.AmbientTempC != nil && *a.AmbientTempC != *b.AmbientTempC {
		return false
	}
	if len(a.DrivingConditions) != len(b.DrivingConditions) {
		return false
	}
	for i := range a.DrivingConditions {
		if a.DrivingConditions[i] != b.DrivingConditions[i] {
			return false
		}
	}
	return true
}

func (s *SymptomRepo) SaveTelegramSymptom(ctx context.Context, state domain.TelegramChatState, messageID int, entry domain.Symptom, size int64) (domain.Symptom, error) {
	var saved domain.Symptom
	if state.ActiveCarID != s.scope.CarID || state.UserID != s.scope.UserID {
		return saved, ErrNotFound
	}
	err := s.telegramCarWrite(ctx, state.ChatID, messageID, func(tx *sql.Tx) error {
		var err error
		saved, _, err = s.insertSymptom(ctx, tx, entry, "", size)
		if err != nil {
			return err
		}
		idle := state.WithoutDraft()
		idle.LastExpenseID, idle.LastAttachmentID, idle.LastIntakeBatchID = nil, nil, nil
		return saveTelegramState(ctx, tx, idle)
	})
	return saved, err
}

const symptomAttachmentColumns = `id, symptom_id, media_kind, file_path, content_type, file_digest, duration_sec, size_bytes, created_at`

func scanSymptomAttachment(row scanner) (domain.SymptomAttachment, error) {
	var item domain.SymptomAttachment
	var digest []byte
	err := row.Scan(&item.ID, &item.SymptomID, &item.MediaKind, &item.FilePath, &item.ContentType, &digest, &item.DurationSec, &item.SizeBytes, &item.CreatedAt)
	if len(digest) > 0 {
		item.FileDigest = digest
	}
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return item, err
}

func (s *SymptomRepo) requireSymptom(ctx context.Context, db rowQuerier, symptomID int64) error {
	var exists int
	err := db.QueryRowContext(ctx, "SELECT 1 FROM symptoms WHERE car_id = ? AND id = ?", s.scope.CarID, symptomID).Scan(&exists)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	return err
}

func (s *SymptomRepo) SymptomAttachments(ctx context.Context, symptomID int64) ([]domain.SymptomAttachment, error) {
	if err := s.requireSymptom(ctx, s.DB, symptomID); err != nil {
		return nil, err
	}
	return queryItems(ctx, s.DB, scanSymptomAttachment,
		"SELECT "+symptomAttachmentColumns+" FROM symptom_attachments WHERE car_id = ? AND symptom_id = ? ORDER BY created_at ASC, id ASC",
		s.scope.CarID, symptomID)
}

func (s *SymptomRepo) SymptomAttachmentsForCar(ctx context.Context) ([]domain.SymptomAttachment, error) {
	return queryItems(ctx, s.DB, scanSymptomAttachment,
		"SELECT "+symptomAttachmentColumns+" FROM symptom_attachments WHERE car_id = ? ORDER BY symptom_id ASC, created_at ASC, id ASC",
		s.scope.CarID)
}

func (s *SymptomRepo) SymptomAttachment(ctx context.Context, symptomID, id int64) (domain.SymptomAttachment, error) {
	return scanSymptomAttachment(s.DB.QueryRowContext(ctx,
		"SELECT "+symptomAttachmentColumns+" FROM symptom_attachments WHERE car_id = ? AND symptom_id = ? AND id = ?",
		s.scope.CarID, symptomID, id))
}

func (s *SymptomRepo) CreateSymptomAttachment(ctx context.Context, item domain.SymptomAttachment) (domain.SymptomAttachment, error) {
	if err := domain.ValidateSymptomAttachment(item); err != nil {
		return domain.SymptomAttachment{}, err
	}
	if path.Dir(item.FilePath) != fmt.Sprintf("users/%d/cars/%d/symptoms", s.scope.UserID, s.scope.CarID) ||
		path.Clean(item.FilePath) != item.FilePath {
		return domain.SymptomAttachment{}, ErrNotFound
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.SymptomAttachment{}, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.SymptomAttachment{}, err
	}
	if err := s.requireSymptom(ctx, tx, item.SymptomID); err != nil {
		return domain.SymptomAttachment{}, err
	}
	if err := s.checkMediaQuota(ctx, tx, item.SizeBytes, 1, false); err != nil {
		return domain.SymptomAttachment{}, err
	}
	item.CreatedAt = domain.Timestamp()
	saved, err := scanSymptomAttachment(tx.QueryRowContext(ctx, `
		INSERT INTO symptom_attachments (car_id, symptom_id, media_kind, file_path, content_type, file_digest, duration_sec, size_bytes, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		RETURNING `+symptomAttachmentColumns,
		s.scope.CarID, item.SymptomID, item.MediaKind, item.FilePath, item.ContentType, item.FileDigest,
		item.DurationSec, item.SizeBytes, item.CreatedAt))
	if err != nil {
		return domain.SymptomAttachment{}, err
	}
	if err := tx.Commit(); err != nil {
		return domain.SymptomAttachment{}, err
	}
	return saved, nil
}

func (s *SymptomRepo) DeleteSymptomAttachment(ctx context.Context, symptomID, id int64) (string, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return "", err
	}
	if err := s.requireSymptom(ctx, tx, symptomID); err != nil {
		return "", err
	}
	var filePath string
	err = tx.QueryRowContext(ctx,
		"DELETE FROM symptom_attachments WHERE car_id = ? AND symptom_id = ? AND id = ? RETURNING file_path",
		s.scope.CarID, symptomID, id).Scan(&filePath)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", err
	}
	if err := tx.Commit(); err != nil {
		return "", err
	}
	return filePath, nil
}

func (s *SymptomRepo) MechanicBriefCosts(ctx context.Context) (int64, int64, error) {
	var count, total int64
	err := s.DB.QueryRowContext(ctx,
		"SELECT COUNT(*), COALESCE(SUM(amount_kopecks), 0) FROM expenses WHERE car_id = ?",
		s.scope.CarID).Scan(&count, &total)
	return total, count, err
}

func (s *SymptomRepo) MechanicBriefPrivateNotes(ctx context.Context) ([]domain.SymptomPrivateNote, error) {
	return queryItems(ctx, s.DB, func(row scanner) (domain.SymptomPrivateNote, error) {
		var note domain.SymptomPrivateNote
		err := row.Scan(&note.Date, &note.Text)
		return note, err
	}, "SELECT entry_date, comment FROM expenses WHERE car_id = ? AND trim(comment) <> '' ORDER BY entry_date DESC, id DESC", s.scope.CarID)
}
