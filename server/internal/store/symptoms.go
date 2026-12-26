package store

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"path"
	"strings"

	"checkin/server/internal/domain"
)

const symptomColumns = `id, recorded_date, odometer_km, note, COALESCE(file_path, ''), COALESCE(content_type, ''), file_digest`

func scanSymptom(row scanner) (domain.Symptom, error) {
	var entry domain.Symptom
	var fileDigest []byte
	err := row.Scan(&entry.ID, &entry.Date, &entry.OdometerKm, &entry.Note, &entry.FilePath, &entry.ContentType, &fileDigest)
	if len(fileDigest) > 0 {
		entry.FileDigest = fileDigest
	}
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return entry, err
}

func (s *SymptomRepo) Symptoms(ctx context.Context) ([]domain.Symptom, error) {
	return queryItems(ctx, s.DB, scanSymptom, "SELECT "+symptomColumns+" FROM symptoms WHERE car_id = ? ORDER BY recorded_date DESC, id DESC", s.scope.CarID)
}

func (s *SymptomRepo) Symptom(ctx context.Context, id int64) (domain.Symptom, error) {
	return s.symptomByID(ctx, s.DB, id)
}

func (s *carCore) symptomByID(ctx context.Context, db rowQuerier, id int64) (domain.Symptom, error) {
	return scanSymptom(db.QueryRowContext(ctx, "SELECT "+symptomColumns+" FROM symptoms WHERE car_id = ? AND id = ?", s.scope.CarID, id))
}

func (s *SymptomRepo) DeleteSymptom(ctx context.Context, id int64) (string, error) {
	var file string
	err := s.DB.QueryRowContext(ctx, "DELETE FROM symptoms WHERE car_id = ? AND id = ? RETURNING COALESCE(file_path, '')", s.scope.CarID, id).Scan(&file)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return file, err
}

func (s *carCore) insertSymptom(ctx context.Context, tx *sql.Tx, entry domain.Symptom, key string) (domain.Symptom, bool, error) {
	entry.Note = strings.TrimSpace(entry.Note)
	if err := domain.ValidateSymptom(entry); err != nil {
		return domain.Symptom{}, false, err
	}
	if entry.FilePath != "" && (path.Dir(entry.FilePath) != fmt.Sprintf("users/%d/cars/%d/symptoms", s.scope.UserID, s.scope.CarID) ||
		path.Clean(entry.FilePath) != entry.FilePath) {
		return domain.Symptom{}, false, ErrNotFound
	}
	saved, err := scanSymptom(tx.QueryRowContext(ctx, `
		INSERT INTO symptoms (car_id, recorded_date, odometer_km, note, file_path, content_type, file_digest, idempotency_key)
		SELECT id, ?, ?, ?, NULLIF(?, ''), NULLIF(?, ''), ?, NULLIF(?, '')
		FROM cars WHERE id = ? AND user_id = ?
		ON CONFLICT (car_id, idempotency_key) DO NOTHING
		RETURNING `+symptomColumns, entry.Date, entry.OdometerKm, entry.Note, entry.FilePath, entry.ContentType, entry.FileDigest, key, s.scope.CarID, s.scope.UserID))
	if errors.Is(err, ErrNotFound) && key != "" {
		// A retry can cross midnight or follow a mileage update. Only the
		// sender's original note and recording identify the request.
		saved, err = scanSymptom(tx.QueryRowContext(ctx, `SELECT `+symptomColumns+` FROM symptoms
			WHERE car_id = ? AND idempotency_key = ? AND note = ? AND content_type IS NOT DISTINCT FROM NULLIF(?, '') AND file_digest IS NOT DISTINCT FROM ?`,
			s.scope.CarID, key, entry.Note, entry.ContentType, entry.FileDigest))
		if errors.Is(err, ErrNotFound) {
			return domain.Symptom{}, false, ErrIdempotencyConflict
		}
		return saved, false, err
	}
	return saved, err == nil, err
}

func (s *SymptomRepo) CreateSymptom(ctx context.Context, entry domain.Symptom, key string, zones ...domain.ServiceZone) (domain.Symptom, bool, error) {
	return s.createSymptom(ctx, entry, key, nil, zones...)
}

func (s *SymptomRepo) CreateSymptomWithReceipt(ctx context.Context, entry domain.Symptom, key string, requestHash [32]byte, zones ...domain.ServiceZone) (domain.Symptom, bool, error) {
	return s.createSymptom(ctx, entry, key, &requestHash, zones...)
}

func (s *carCore) createSymptom(ctx context.Context, entry domain.Symptom, key string, requestHash *[32]byte, zones ...domain.ServiceZone) (domain.Symptom, bool, error) {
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
			saved, err := s.symptomByID(ctx, tx, receipt.RecordID)
			return saved, false, err
		}
		existing, err := scanSymptom(tx.QueryRowContext(ctx, "SELECT "+symptomColumns+" FROM symptoms WHERE car_id = ? AND idempotency_key = ?", s.scope.CarID, key))
		if err == nil {
			if existing.Note != strings.TrimSpace(entry.Note) || !sameSymptomMedia(existing, entry) {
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
	saved, created, err := s.insertSymptom(ctx, tx, entry, key)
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
		if err = s.setServiceZones(ctx, tx, "symptom", saved.ID, zones); err != nil {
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
	return a.ContentType == b.ContentType && bytes.Equal(a.FileDigest, b.FileDigest)
}

func (s *SymptomRepo) SaveTelegramSymptom(ctx context.Context, state domain.TelegramChatState, messageID int, entry domain.Symptom) (domain.Symptom, error) {
	var saved domain.Symptom
	if state.ActiveCarID != s.scope.CarID || state.UserID != s.scope.UserID {
		return saved, ErrNotFound
	}
	err := s.telegramCarWrite(ctx, state.ChatID, messageID, func(tx *sql.Tx) error {
		var err error
		saved, _, err = s.insertSymptom(ctx, tx, entry, "")
		if err != nil {
			return err
		}
		idle := state.WithoutDraft()
		idle.LastExpenseID, idle.LastAttachmentID, idle.LastIntakeBatchID = nil, nil, nil
		return saveTelegramState(ctx, tx, idle)
	})
	return saved, err
}
