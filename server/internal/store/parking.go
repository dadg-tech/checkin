package store

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"checkin/server/internal/domain"
)

type ParkingPhotoFile struct {
	Path string
	MIME string
	Size int64
}

const parkingColumns = `id, car_id, spot_note, zone_code, city_code, latitude, longitude,
	photo_path <> '', started_at, expires_at, warn_minutes, warn_sent_at, hourly_rate_kopecks,
	expense_id, ended_at, created_at, updated_at` + authorByID + "created_by)"

func scanParking(row scanner) (domain.ParkingSession, error) {
	var p domain.ParkingSession
	var author sql.NullString
	err := row.Scan(&p.ID, &p.CarID, &p.SpotNote, &p.ZoneCode, &p.CityCode, &p.Latitude,
		&p.Longitude, &p.HasPhoto, &p.StartedAt, &p.ExpiresAt, &p.WarnMinutes, &p.WarnSentAt,
		&p.HourlyRateKopecks, &p.ExpenseID, &p.EndedAt, &p.CreatedAt, &p.UpdatedAt, &author)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	p.CreatedBy = decodeAuthor(author)
	return p, err
}

func (s *ParkingRepo) activeParking(ctx context.Context, db rowQuerier) (*domain.ParkingSession, error) {
	p, err := scanParking(db.QueryRowContext(ctx, "SELECT "+parkingColumns+" FROM parking_sessions WHERE car_id = ? AND ended_at IS NULL", s.scope.CarID))
	if errors.Is(err, ErrNotFound) {
		return nil, nil
	}
	return &p, err
}

func (s *ParkingRepo) ActiveParking(ctx context.Context) (*domain.ParkingSession, error) {
	return s.activeParking(ctx, s.DB)
}

func (s *ParkingRepo) parkingByID(ctx context.Context, db rowQuerier, id int64) (domain.ParkingSession, error) {
	return scanParking(db.QueryRowContext(ctx, "SELECT "+parkingColumns+" FROM parking_sessions WHERE car_id = ? AND id = ?", s.scope.CarID, id))
}

func (s *ParkingRepo) ParkingByID(ctx context.Context, id int64) (domain.ParkingSession, error) {
	return s.parkingByID(ctx, s.DB, id)
}

func (s *carCore) parkingActor() domain.UserID {
	if s.scope.ActorID != 0 {
		return s.scope.ActorID
	}
	return s.scope.UserID
}

func (s *ParkingRepo) parkingAuthor(p domain.ParkingSession) error {
	if s.scope.Role == string(domain.RoleEditor) && (p.CreatedBy == nil || p.CreatedBy.ID != s.parkingActor()) {
		return ErrRecordForbidden
	}
	return nil
}

func (s *ParkingRepo) writableParking(ctx context.Context, tx *sql.Tx, id int64) (domain.ParkingSession, error) {
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.ParkingSession{}, err
	}
	p, err := s.parkingByID(ctx, tx, id)
	if err != nil {
		return p, err
	}
	return p, s.parkingAuthor(p)
}

func parkingTime(t time.Time) string {
	return t.UTC().Format(time.RFC3339)
}

func (s *ParkingRepo) StartParking(ctx context.Context, in domain.StartParkingInput, photo *ParkingPhotoFile, now time.Time) (domain.ParkingSession, string, error) {
	var p domain.ParkingSession
	if err := in.Validate(); err != nil {
		return p, "", err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return p, "", err
	}
	defer tx.Rollback()
	if err = s.requireActiveCarTx(ctx, tx); err != nil {
		return p, "", err
	}
	active, err := s.activeParking(ctx, tx)
	if err != nil {
		return p, "", err
	}
	stamp := parkingTime(now)
	if active != nil {
		if err = s.parkingAuthor(*active); err != nil {
			return p, "", err
		}
		if _, err = tx.ExecContext(ctx, "UPDATE parking_sessions SET ended_at = ?, updated_at = ? WHERE car_id = ? AND id = ?", stamp, stamp, s.scope.CarID, active.ID); err != nil {
			return p, "", err
		}
	}
	var expires *string
	if in.DurationMinutes != nil {
		expires = new(parkingTime(now.Add(time.Duration(*in.DurationMinutes) * time.Minute)))
	}
	warn := domain.DefaultParkingWarnMinutes
	if in.WarnMinutes != nil {
		warn = *in.WarnMinutes
	}
	var file ParkingPhotoFile
	if photo != nil {
		file = *photo
	}
	p, err = scanParking(tx.QueryRowContext(ctx, `INSERT INTO parking_sessions
		(car_id, spot_note, zone_code, city_code, latitude, longitude, photo_path, photo_mime, photo_size,
		 started_at, expires_at, warn_minutes, hourly_rate_kopecks, created_by, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING `+parkingColumns,
		s.scope.CarID, in.SpotNote, in.ZoneCode, in.CityCode, in.Latitude, in.Longitude,
		file.Path, file.MIME, file.Size, stamp, expires, warn, in.HourlyRateKopecks, s.parkingActor(), stamp, stamp))
	if err != nil {
		return p, "", err
	}
	return p, "", tx.Commit()
}

func (s *ParkingRepo) UpdateParking(ctx context.Context, id int64, in domain.UpdateParkingInput, now time.Time) (domain.ParkingSession, error) {
	var p domain.ParkingSession
	if err := domain.ValidateParkingMinutes("extendMinutes", in.ExtendMinutes); err != nil {
		return p, err
	}
	if in.ExtendMinutes != nil && (in.DurationMinutes != nil || in.ClearTimer) || in.DurationMinutes != nil && in.ClearTimer {
		return p, &domain.ValidationError{Field: "durationMinutes", Message: "Выберите одно действие с таймером."}
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return p, err
	}
	defer tx.Rollback()
	p, err = s.writableParking(ctx, tx, id)
	if err != nil {
		return p, err
	}
	if p.EndedAt != nil {
		return p, ErrNotFound
	}

	values := domain.StartParkingInput{
		SpotNote: p.SpotNote, ZoneCode: p.ZoneCode, CityCode: p.CityCode,
		Latitude: p.Latitude, Longitude: p.Longitude, DurationMinutes: in.DurationMinutes,
		HourlyRateKopecks: p.HourlyRateKopecks,
	}
	if in.SpotNote != nil {
		values.SpotNote = *in.SpotNote
	}
	if in.ZoneCode != nil {
		values.ZoneCode = *in.ZoneCode
	}
	if in.CityCode != nil {
		values.CityCode = *in.CityCode
	}
	if in.ClearLocation || in.Latitude != nil || in.Longitude != nil {
		values.Latitude, values.Longitude = in.Latitude, in.Longitude
	}
	if in.ClearHourlyRate || in.HourlyRateKopecks != nil {
		values.HourlyRateKopecks = in.HourlyRateKopecks
	}
	if err = values.Validate(); err != nil {
		return p, err
	}
	previousExpiry := p.ExpiresAt
	switch {
	case in.ClearTimer:
		p.ExpiresAt, p.WarnSentAt = nil, nil
	case in.DurationMinutes != nil:
		setParkingExpiry(&p, now, now.Add(time.Duration(*in.DurationMinutes)*time.Minute))
	case in.ExtendMinutes != nil:
		base := now
		if p.ExpiresAt != nil {
			expiry, err := time.Parse(time.RFC3339, *p.ExpiresAt)
			if err != nil {
				return p, err
			}
			if expiry.After(base) {
				base = expiry
			}
		}
		setParkingExpiry(&p, now, base.Add(time.Duration(*in.ExtendMinutes)*time.Minute))
	}
	clearClaim := in.ClearTimer || p.ExpiresAt != nil && (previousExpiry == nil || *p.ExpiresAt != *previousExpiry)
	p, err = scanParking(tx.QueryRowContext(ctx, `UPDATE parking_sessions SET
		spot_note = ?, zone_code = ?, city_code = ?, latitude = ?, longitude = ?,
		expires_at = ?, warn_sent_at = ?, hourly_rate_kopecks = ?, updated_at = ?,
		warn_claim_token = CASE WHEN ? THEN NULL ELSE warn_claim_token END,
		warn_claimed_at = CASE WHEN ? THEN NULL ELSE warn_claimed_at END
		WHERE car_id = ? AND id = ? RETURNING `+parkingColumns,
		values.SpotNote, values.ZoneCode, values.CityCode, values.Latitude, values.Longitude,
		p.ExpiresAt, p.WarnSentAt, values.HourlyRateKopecks, parkingTime(now), clearClaim, clearClaim, s.scope.CarID, id))
	if err != nil {
		return p, err
	}
	return p, tx.Commit()
}

func setParkingExpiry(p *domain.ParkingSession, now, expires time.Time) {
	stamp := parkingTime(expires)
	if (p.ExpiresAt == nil || *p.ExpiresAt != stamp) && expires.Add(-time.Duration(p.WarnMinutes)*time.Minute).After(now) {
		p.WarnSentAt = nil
	}
	p.ExpiresAt = &stamp
}

func (s *ParkingRepo) ParkingPhotoFile(ctx context.Context, id int64) (ParkingPhotoFile, error) {
	var p ParkingPhotoFile
	err := s.DB.QueryRowContext(ctx, `SELECT photo_path, photo_mime, photo_size
		FROM parking_sessions WHERE car_id = ? AND id = ? AND photo_path <> ''`, s.scope.CarID, id).Scan(&p.Path, &p.MIME, &p.Size)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return p, err
}

func (s *ParkingRepo) SetParkingPhoto(ctx context.Context, id int64, photo ParkingPhotoFile, now time.Time) (domain.ParkingSession, string, error) {
	return s.setParkingPhoto(ctx, id, photo, nil, now)
}

func (s *ParkingRepo) SetParkingPhotoWithNote(ctx context.Context, id int64, photo ParkingPhotoFile, note string, now time.Time) (domain.ParkingSession, string, error) {
	in := domain.StartParkingInput{SpotNote: note}
	if err := in.Validate(); err != nil {
		return domain.ParkingSession{}, "", err
	}
	return s.setParkingPhoto(ctx, id, photo, &in.SpotNote, now)
}

func (s *ParkingRepo) setParkingPhoto(ctx context.Context, id int64, photo ParkingPhotoFile, note *string, now time.Time) (domain.ParkingSession, string, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.ParkingSession{}, "", err
	}
	defer tx.Rollback()
	p, err := s.writableParking(ctx, tx, id)
	if err != nil {
		return p, "", err
	}
	var old string
	if err = tx.QueryRowContext(ctx, "SELECT photo_path FROM parking_sessions WHERE car_id = ? AND id = ?", s.scope.CarID, id).Scan(&old); err != nil {
		return p, "", err
	}
	p, err = scanParking(tx.QueryRowContext(ctx, `UPDATE parking_sessions SET
		photo_path = ?, photo_mime = ?, photo_size = ?, spot_note = COALESCE(?, spot_note), updated_at = ?
		WHERE car_id = ? AND id = ? RETURNING `+parkingColumns, photo.Path, photo.MIME, photo.Size, note, parkingTime(now), s.scope.CarID, id))
	if err != nil {
		return p, "", err
	}
	return p, old, tx.Commit()
}

func (s *ParkingRepo) FinishParking(ctx context.Context, id int64, now time.Time) (domain.ParkingSession, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.ParkingSession{}, err
	}
	defer tx.Rollback()
	p, err := s.writableParking(ctx, tx, id)
	if err != nil || p.EndedAt != nil {
		return p, err
	}
	stamp := parkingTime(now)
	p, err = scanParking(tx.QueryRowContext(ctx, `UPDATE parking_sessions SET ended_at = ?, updated_at = ?
		WHERE car_id = ? AND id = ? RETURNING `+parkingColumns, stamp, stamp, s.scope.CarID, id))
	if err != nil {
		return p, err
	}
	return p, tx.Commit()
}

func (s *ParkingRepo) RecordParkingExpense(ctx context.Context, id, amountKopecks int64, date, comment, key string, now time.Time) (domain.ParkingSession, domain.Expense, bool, error) {
	return s.SaveParkingExpense(ctx, id, domain.RecordParkingExpenseInput{
		AmountKopecks: amountKopecks, Date: date, Comment: comment,
	}, key, now)
}

func (s *ParkingRepo) SaveParkingExpense(ctx context.Context, id int64, in domain.RecordParkingExpenseInput, key string, now time.Time) (domain.ParkingSession, domain.Expense, bool, error) {
	var e domain.Expense
	if err := domain.ValidateIdempotencyKey(key); err != nil {
		return domain.ParkingSession{}, e, false, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.ParkingSession{}, e, false, err
	}
	defer tx.Rollback()
	p, err := s.writableParking(ctx, tx, id)
	if err != nil {
		return p, e, false, err
	}
	var digest [sha256.Size]byte
	var replay bool
	if key != "" {
		// Hash the submitted date before applying the default so a retry can cross midnight.
		payload, err := json.Marshal([]any{id, in})
		if err != nil {
			return p, e, false, err
		}
		digest = sha256.Sum256(payload)
		receipt, found, err := s.lookupIdempotencyReceipt(ctx, tx, IdempotencyParkingExpense, key, digest)
		if err != nil {
			return p, e, false, err
		}
		if found && (p.ExpenseID == nil || *p.ExpenseID != receipt.RecordID) {
			return p, e, false, ErrIdempotencyConflict
		}
		replay = found
	}
	created := p.ExpenseID == nil
	if created {
		if in.Date == "" {
			in.Date = now.In(domain.MoscowLocation).Format(time.DateOnly)
		}
		if in.AmountKopecks <= 0 {
			return p, e, false, &domain.ValidationError{Field: "amountKopecks", Message: "Укажите сумму больше нуля."}
		}
		e = domain.Expense{
			Category: domain.Parking, Amount: domain.Kopecks(in.AmountKopecks), Date: in.Date,
			DatePrecision: domain.DateDay, Comment: in.Comment, Source: domain.Manual, TripID: in.TripID,
		}
		if err = domain.PrepareExpense(&e); err != nil {
			return p, e, false, err
		}
		// The session owns the payment, independently of journal creation keys.
		e, err = s.createCarExpense(WithActor(ctx, s.parkingActor()), tx, e, nil)
	} else {
		e, err = scanExpenseWithCount(tx.QueryRowContext(ctx, "SELECT "+expenseSelectCols(s.isPG())+" FROM expenses e WHERE e.car_id = ? AND e.id = ?", s.scope.CarID, *p.ExpenseID))
	}
	if err != nil {
		return p, e, false, err
	}
	if replay {
		return p, e, false, nil
	}
	if !created && !sameTripAssignment(in.TripID, e.TripID) {
		return p, e, false, &domain.ValidationError{Field: "tripId", Message: "Расход за парковку уже записан с другой привязкой к поездке."}
	}
	if key != "" {
		if err := s.saveIdempotencyReceipt(ctx, tx, IdempotencyParkingExpense, key, digest, e.ID, created); err != nil {
			return p, e, false, err
		}
	}
	if created || in.Finish && p.EndedAt == nil {
		stamp := parkingTime(now)
		p, err = scanParking(tx.QueryRowContext(ctx, `UPDATE parking_sessions SET expense_id = ?, updated_at = ?,
			ended_at = CASE WHEN ? THEN COALESCE(ended_at, ?) ELSE ended_at END
			WHERE car_id = ? AND id = ? RETURNING `+parkingColumns, e.ID, stamp, in.Finish, stamp, s.scope.CarID, id))
		if err != nil {
			return p, e, false, err
		}
	}
	if err = tx.Commit(); err != nil {
		return p, e, false, err
	}
	return p, e, created, nil
}

type DueParkingWarning struct {
	ClaimToken   string
	Session      domain.ParkingSession
	CarName      string
	OwnerID      domain.UserID
	UserID       domain.UserID
	TelegramID   int64
	TelegramSent bool
	WebPushSent  bool
}

func (w DueParkingWarning) deliveryKey() string {
	return fmt.Sprintf("parking:%d:%s", w.Session.ID, *w.Session.ExpiresAt)
}

func (s *ReminderJobRepo) ClaimDueParkingWarnings(ctx context.Context, now time.Time, limit int, available ...domain.NotificationChannel) ([]DueParkingWarning, error) {
	if limit <= 0 {
		return nil, nil
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	telegram := len(available) == 0 || slices.Contains(available, domain.ChannelTelegram)
	push := len(available) == 0 || slices.Contains(available, domain.ChannelWebPush)
	lock := ""
	dueExpr := `? >= unixepoch(p.expires_at) - p.warn_minutes * 60`
	if s.IsPostgres() {
		lock = " FOR UPDATE OF p SKIP LOCKED"
		dueExpr = `? >= EXTRACT(EPOCH FROM p.expires_at::timestamptz)::BIGINT - p.warn_minutes * 60`
	}
	rows, err := tx.QueryContext(ctx, `SELECT p.id FROM parking_sessions p JOIN cars c ON c.id = p.car_id
		LEFT JOIN users author ON author.id = p.created_by
		JOIN users u ON u.id = COALESCE(author.id, c.user_id)
		WHERE p.ended_at IS NULL AND p.expires_at IS NOT NULL AND p.warn_sent_at IS NULL AND c.archived_at IS NULL
			AND (p.warn_claim_token IS NULL OR p.warn_claimed_at <= ?)
			AND ((? AND `+telegramChannelReady+`) OR (? AND p.expires_at > ? AND `+webPushChannelReady+`))
			AND `+dueExpr+`
		ORDER BY p.expires_at, p.id LIMIT ?`+lock, parkingTime(now.Add(-2*time.Minute)), telegram, push, parkingTime(now), now.Unix(), limit)
	if err != nil {
		return nil, err
	}
	ids := make([]int64, 0)
	for rows.Next() {
		var id int64
		if err = rows.Scan(&id); err != nil {
			rows.Close()
			return nil, err
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	warnings := make([]DueParkingWarning, 0, len(ids))
	for _, id := range ids {
		w := DueParkingWarning{ClaimToken: rand.Text()}
		w.Session, err = scanParking(tx.QueryRowContext(ctx, `UPDATE parking_sessions
			SET warn_claim_token = ?, warn_claimed_at = ? WHERE id = ? RETURNING `+parkingColumns,
			w.ClaimToken, parkingTime(now), id))
		if err != nil {
			return nil, err
		}
		err = tx.QueryRowContext(ctx, `SELECT c.name, c.user_id,
			u.id, COALESCE(u.telegram_id,0),
			EXISTS(SELECT 1 FROM reminder_outbox o WHERE o.car_id=c.id AND o.dedup_key=? AND o.state='sent'),
			EXISTS(SELECT 1 FROM notification_channel_outbox o WHERE o.car_id=c.id AND o.dedup_key=? AND o.channel='web_push' AND o.state='sent')
			FROM cars c LEFT JOIN users author ON author.id = ?
			JOIN users u ON u.id = COALESCE(author.id, c.user_id)
			WHERE c.id = ?`, w.deliveryKey(), w.deliveryKey(), parkingAuthorID(w.Session), w.Session.CarID).
			Scan(&w.CarName, &w.OwnerID, &w.UserID, &w.TelegramID, &w.TelegramSent, &w.WebPushSent)
		if err != nil {
			return nil, err
		}
		warnings = append(warnings, w)
	}
	return warnings, tx.Commit()
}

func parkingAuthorID(p domain.ParkingSession) any {
	if p.CreatedBy == nil {
		return nil
	}
	return p.CreatedBy.ID
}

func (s *ParkingRepo) ClaimedParkingWarning(ctx context.Context, id int64, claimToken string) (domain.ParkingSession, error) {
	return scanParking(s.DB.QueryRowContext(ctx, `SELECT `+parkingColumns+` FROM parking_sessions
		WHERE car_id = ? AND id = ? AND warn_claim_token = ? AND ended_at IS NULL
			AND expires_at IS NOT NULL AND warn_sent_at IS NULL`, s.scope.CarID, id, claimToken))
}

func (s *ReminderJobRepo) RecordParkingDelivery(ctx context.Context, w DueParkingWarning, channel domain.NotificationChannel) error {
	var insert string
	switch channel {
	case domain.ChannelTelegram:
		insert = `INSERT INTO reminder_outbox(car_id,dedup_key,state,attempt) SELECT car_id,?, 'sent',?`
	case domain.ChannelWebPush:
		insert = `INSERT INTO notification_channel_outbox(car_id,dedup_key,state,attempt,channel) SELECT car_id,?, 'sent',?,'web_push'`
	default:
		return ErrNotFound
	}
	_, err := s.DB.ExecContext(ctx, insert+` FROM parking_sessions
		WHERE id=? AND car_id=? AND warn_claim_token=? ON CONFLICT DO NOTHING`,
		w.deliveryKey(), fmt.Sprintf("completed:%d", w.UserID), w.Session.ID, w.Session.CarID, w.ClaimToken)
	return err
}

func (s *ReminderJobRepo) ConfirmParkingWarningSent(ctx context.Context, id int64, claimToken string, sentAt time.Time) error {
	_, err := s.DB.ExecContext(ctx, `UPDATE parking_sessions
		SET warn_sent_at = ?, warn_claim_token = NULL, warn_claimed_at = NULL
		WHERE id = ? AND warn_claim_token = ?`, parkingTime(sentAt), id, claimToken)
	return err
}

func (s *ReminderJobRepo) ReleaseParkingWarning(ctx context.Context, id int64, claimToken string) error {
	_, err := s.DB.ExecContext(ctx, `UPDATE parking_sessions
		SET warn_claim_token = NULL, warn_claimed_at = NULL WHERE id = ? AND warn_claim_token = ?`, id, claimToken)
	return err
}
