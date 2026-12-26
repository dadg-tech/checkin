package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"unicode"

	"checkin/server/internal/domain"
)

type CarNoteInput struct {
	Kind string `json:"kind"`
	Text string `json:"text"`
}

type CarNote struct {
	ID        int64  `json:"id"`
	Kind      string `json:"kind"`
	Text      string `json:"text"`
	CreatedAt string `json:"createdAt"`
	FileName  string `json:"fileName"`
	MIMEType  string `json:"mimeType"`
}

type MobileRecords struct {
	Notes         []CarNote `json:"notes"`
	LicenseExpiry *string   `json:"licenseExpiry"`
	OSAGOExpiry   *string   `json:"osagoExpiry"`
	ReadEvents    []string  `json:"readEvents"`
}

const carNoteColumns = "id, kind, body, created_at, file_name, mime_type"

func scanCarNote(row scanner) (CarNote, error) {
	var note CarNote
	err := row.Scan(&note.ID, &note.Kind, &note.Text, &note.CreatedAt, &note.FileName, &note.MIMEType)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return note, err
}

func (s *CarRepo) mobileActor() domain.UserID {
	if s.scope.ActorID != 0 {
		return s.scope.ActorID
	}
	return s.scope.UserID
}

func (s *CarRepo) MobileRecords(ctx context.Context) (MobileRecords, error) {
	var records MobileRecords
	actor, carID := s.mobileActor(), s.scope.CarID
	err := s.DB.QueryRowContext(ctx, `
		SELECT (SELECT expiry FROM driver_license_expiries WHERE user_id = ?),
		       (SELECT expiry FROM car_osago_expiries WHERE car_id = ?)`,
		actor, carID).Scan(&records.LicenseExpiry, &records.OSAGOExpiry)
	if err != nil {
		return records, err
	}
	records.Notes, err = queryItemsInto(ctx, s.DB, scanCarNote, []CarNote{},
		"SELECT "+carNoteColumns+" FROM car_notes WHERE car_id = ? ORDER BY id DESC", carID)
	if err != nil {
		return records, err
	}
	records.ReadEvents, err = queryItemsInto(ctx, s.DB, func(row scanner) (string, error) {
		var key string
		err := row.Scan(&key)
		return key, err
	}, []string{}, "SELECT event_key FROM car_event_reads WHERE car_id = ? AND user_id = ? ORDER BY event_key", carID, actor)
	return records, err
}

func (s *CarRepo) CreateCarNote(ctx context.Context, input CarNoteInput, key string, file *domain.Attachment) (CarNote, bool, error) {
	var note CarNote
	if strings.TrimSpace(key) == "" {
		return note, false, &domain.ValidationError{Field: "Idempotency-Key", Message: "Укажите ключ записи."}
	}
	if err := domain.ValidateIdempotencyKey(key); err != nil {
		return note, false, err
	}
	if input.Kind != "note" && input.Kind != "issue" {
		return note, false, &domain.ValidationError{Field: "kind", Message: "Выберите заметку или проблему."}
	}
	input.Text = strings.TrimSpace(input.Text)
	if (input.Text == "" && file == nil) || strings.ContainsRune(input.Text, 0) {
		return note, false, &domain.ValidationError{Field: "text", Message: "Введите текст заметки или прикрепите файл."}
	}
	if err := domain.ValidateLength("text", input.Text, 2000); err != nil {
		return note, false, err
	}
	var fileName, mimeType string
	var filePath *string
	var fileDigest []byte
	if file != nil {
		fileName, mimeType, filePath, fileDigest = file.OriginalName, file.ContentType, &file.FilePath, file.FileDigest
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return note, false, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return note, false, err
	}
	id, created, err := s.recordActionTx(ctx, tx, "http:car-note:"+key, []any{input, fileName, fileDigest}, func(tx *sql.Tx) (int64, error) {
		var id int64
		err := tx.QueryRowContext(ctx, `
			INSERT INTO car_notes (car_id, created_by_user_id, kind, body, created_at, file_path, file_name, mime_type)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
			s.scope.CarID, s.mobileActor(), input.Kind, input.Text, domain.Timestamp(), filePath, fileName, mimeType).Scan(&id)
		return id, err
	})
	if err != nil {
		return note, false, err
	}
	note, err = scanCarNote(tx.QueryRowContext(ctx, "SELECT "+carNoteColumns+" FROM car_notes WHERE car_id = ? AND id = ?", s.scope.CarID, id))
	if err != nil {
		return CarNote{}, false, err
	}
	if err := tx.Commit(); err != nil {
		return CarNote{}, false, err
	}
	return note, created, nil
}

func (s *CarRepo) CarNoteFile(ctx context.Context, id int64) (domain.Attachment, error) {
	var file domain.Attachment
	err := s.DB.QueryRowContext(ctx, `
		SELECT file_path, file_name, mime_type FROM car_notes
		WHERE car_id = ? AND id = ? AND file_path IS NOT NULL`, s.scope.CarID, id).
		Scan(&file.FilePath, &file.OriginalName, &file.ContentType)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return file, err
}

func (s *CarRepo) SaveDocumentExpiry(ctx context.Context, kind string, expiry *string) error {
	if expiry != nil {
		if err := domain.ValidateDate("expiry", *expiry); err != nil {
			return err
		}
	}
	var table, column string
	var id int64
	switch kind {
	case "license":
		table, column, id = "driver_license_expiries", "user_id", int64(s.mobileActor())
	case "osago":
		if err := s.requireOwner(ctx); err != nil {
			return err
		}
		table, column, id = "car_osago_expiries", "car_id", int64(s.scope.CarID)
	default:
		return &domain.ValidationError{Field: "kind", Message: "Выберите водительские права или ОСАГО."}
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return err
	}
	if expiry == nil {
		_, err = tx.ExecContext(ctx, "DELETE FROM "+table+" WHERE "+column+" = ?", id)
	} else {
		_, err = tx.ExecContext(ctx, "INSERT INTO "+table+" ("+column+", expiry) VALUES (?, ?) ON CONFLICT ("+column+") DO UPDATE SET expiry = excluded.expiry", id, *expiry)
	}
	if err != nil {
		return err
	}
	return tx.Commit()
}

func (s *CarRepo) MarkCarEventsRead(ctx context.Context, keys []string) error {
	if len(keys) > 200 || keys == nil {
		return &domain.ValidationError{Field: "keys", Message: "Передайте список из не более чем 200 ключей событий."}
	}
	for _, key := range keys {
		if key == "" || key != strings.TrimSpace(key) || strings.ContainsFunc(key, unicode.IsControl) {
			return &domain.ValidationError{Field: "keys", Message: "Укажите допустимые ключи событий."}
		}
		if err := domain.ValidateLength("keys", key, 160); err != nil {
			return err
		}
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return err
	}
	if len(keys) == 0 {
		return nil
	}
	var query strings.Builder
	query.Grow(105 + 11*len(keys))
	query.WriteString("INSERT INTO car_event_reads (car_id, user_id, event_key) VALUES ")
	args := make([]any, 0, 3*len(keys))
	carID, actor := s.scope.CarID, s.mobileActor()
	for i, key := range keys {
		if i > 0 {
			query.WriteString(", ")
		}
		query.WriteString("(?, ?, ?)")
		args = append(args, carID, actor, key)
	}
	query.WriteString(" ON CONFLICT (car_id, user_id, event_key) DO NOTHING")
	if _, err := tx.ExecContext(ctx, query.String(), args...); err != nil {
		return err
	}
	return tx.Commit()
}
