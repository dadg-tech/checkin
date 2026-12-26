package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"strings"
	"time"

	"checkin/server/internal/domain"
)

var (
	ErrHistoryTransferred = errors.New("car history has already been transferred")
	ErrHistoryEmpty       = errors.New("no technical history to transfer")
)

const historyTransferTTL = 7 * 24 * time.Hour

func (s *storeCore) checkTransferOwner(ctx context.Context, ownerID domain.UserID, carID domain.CarID) error {
	if actor, ok := actorID(ctx); ok && actor != ownerID {
		return ErrCarForbidden
	}
	_, err := s.owner.CarScope(ctx, ownerID, carID)
	return err
}

func (s *SharingRepo) HistoryTransferActive(ctx context.Context, ownerID domain.UserID, carID domain.CarID) (bool, error) {
	if err := s.checkTransferOwner(ctx, ownerID, carID); err != nil {
		return false, err
	}
	var active bool
	err := s.DB.QueryRowContext(ctx, `
		SELECT EXISTS (SELECT 1 FROM history_transfers
		               WHERE car_id = ? AND expires_at > ?)`, carID, time.Now().Unix()).Scan(&active)
	return active, err
}

func (s *SharingRepo) CreateHistoryTransfer(ctx context.Context, ownerID domain.UserID, carID domain.CarID) (string, error) {
	if err := s.checkTransferOwner(ctx, ownerID, carID); err != nil {
		return "", err
	}
	token, err := newShareToken()
	if err != nil {
		return "", err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	owner, err := s.queryUser(ctx, tx, ownerID)
	if err != nil {
		return "", err
	}
	if !owner.Access.AllowsWrite() {
		return "", domain.ErrAccessReadOnly
	}
	if err := requireTechnicalHistory(ctx, tx, s.IsPostgres(), carID); err != nil {
		return "", err
	}
	digest := sha256.Sum256([]byte(token))
	result, err := tx.ExecContext(ctx, `
		INSERT INTO history_transfers (car_id, digest, expires_at)
		SELECT id, ?, ? FROM cars WHERE id = ? AND user_id = ? AND archived_at IS NULL
		ON CONFLICT (car_id) DO UPDATE SET digest = excluded.digest, expires_at = excluded.expires_at
		WHERE history_transfers.accepted_at IS NULL`, digest[:], time.Now().Add(historyTransferTTL).Unix(), carID, ownerID)
	if err = checkDeleted(result, err); err != nil {
		if errors.Is(err, ErrNotFound) {
			return "", ErrHistoryTransferred
		}
		return "", err
	}
	return token, tx.Commit()
}

func (s *SharingRepo) RevokeHistoryTransfer(ctx context.Context, ownerID domain.UserID, carID domain.CarID) error {
	if err := s.checkTransferOwner(ctx, ownerID, carID); err != nil {
		return err
	}
	_, err := s.DB.ExecContext(ctx, `
		DELETE FROM history_transfers WHERE car_id = ? AND accepted_at IS NULL`, carID)
	return err
}

type historyVehicle struct {
	id         domain.CarID
	owner      domain.UserID
	name, spec string
	redact     func(string) string
}

func lookupHistoryTransfer(ctx context.Context, db rowQuerier, token string) (historyVehicle, error) {
	var car historyVehicle
	if len(token) != 43 {
		return car, ErrNotFound
	}
	digest := sha256.Sum256([]byte(token))
	var vin, plate string
	err := db.QueryRowContext(ctx, `
		SELECT c.id, c.user_id, c.name, c.spec, c.vin, c.plate
		FROM history_transfers t JOIN cars c ON c.id = t.car_id
		WHERE t.digest = ? AND t.expires_at > ? AND c.archived_at IS NULL`, digest[:], time.Now().Unix()).
		Scan(&car.id, &car.owner, &car.name, &car.spec, &vin, &plate)
	if errors.Is(err, sql.ErrNoRows) {
		return historyVehicle{}, ErrNotFound
	}
	if err != nil {
		return historyVehicle{}, err
	}
	car.redact = redactCarIdentifiers(vin, plate)
	car.name = car.redact(car.name)
	if strings.TrimSpace(car.name) == "" {
		car.name = defaultCarName
	}
	car.spec = car.redact(car.spec)
	return car, nil
}

func (s *SharingRepo) HistoryTransferName(ctx context.Context, token string) (string, error) {
	car, err := lookupHistoryTransfer(ctx, s.DB, token)
	return car.name, err
}

// HistoryTransferOwnerID identifies the account whose membership must be
// refreshed before the transaction can archive the original vehicle.
func (s *SharingRepo) HistoryTransferOwnerID(ctx context.Context, token string) (domain.UserID, error) {
	car, err := lookupHistoryTransfer(ctx, s.DB, token)
	return car.owner, err
}

func (s *SharingRepo) AcceptHistoryTransfer(ctx context.Context, buyerID domain.UserID, token string) (domain.CarOption, error) {
	s.RenewDADGPay(ctx, buyerID)
	_, car, err := s.acceptHistoryTransfer(ctx, buyerID, 0, "", token)
	return car, err
}

// AcceptGuestHistoryTransfer takes a verified Telegram identity. Creating a new
// account and granting access must roll back if the link cannot be redeemed.
func (s *SharingRepo) AcceptGuestHistoryTransfer(ctx context.Context, telegramID int64, name, token string) (domain.UserID, domain.CarOption, error) {
	if telegramID <= 0 {
		return 0, domain.CarOption{}, errInvalidTelegram
	}
	return s.acceptHistoryTransfer(ctx, 0, telegramID, name, token)
}

func (s *storeCore) acceptHistoryTransfer(ctx context.Context, buyerID domain.UserID, telegramID int64, name, token string) (domain.UserID, domain.CarOption, error) {
	var car domain.CarOption
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return 0, car, err
	}
	defer tx.Rollback()
	source, err := lookupHistoryTransfer(ctx, tx, token)
	if err != nil {
		return 0, car, err
	}
	if telegramID > 0 {
		buyerID, _, err = s.ensureUserRecord(ctx, tx, telegramID, strings.TrimSpace(name))
		if err != nil {
			return 0, car, err
		}
	}
	if buyerID == source.owner {
		return 0, car, ErrCarForbidden
	}
	// Accepting the transfer also archives the seller's car. A previously
	// issued link cannot authorize that change after the seller loses access.
	seller, err := s.queryUser(ctx, tx, source.owner)
	if err != nil {
		return 0, car, err
	}
	if !seller.Access.AllowsWrite() {
		return 0, car, domain.ErrAccessReadOnly
	}
	if err := requireTechnicalHistory(ctx, tx, s.IsPostgres(), source.id); err != nil {
		return 0, car, err
	}
	now := domain.Timestamp()
	// Claim once, before writing anything to the buyer's garage. Archiving
	// invalidates both sharing routes but preserves the accepted marker.
	result, err := tx.ExecContext(ctx, `
		UPDATE history_transfers SET digest = NULL, expires_at = NULL, accepted_at = ?
		WHERE car_id = ? AND accepted_at IS NULL AND expires_at > ?`, now, source.id, time.Now().Unix())
	if err = checkDeleted(result, err); err != nil {
		return 0, car, err
	}
	buyer, err := s.queryUser(ctx, tx, buyerID)
	if err != nil {
		return 0, car, err
	}
	if !buyer.Access.AllowsWrite() {
		err = tx.QueryRowContext(ctx, `
			UPDATE users SET history_guest_at = ?, updated_at = ?
			WHERE id = ? AND has_joined_channel = 0 RETURNING id`, now, now, buyerID).Scan(&buyerID)
		if errors.Is(err, sql.ErrNoRows) {
			return 0, car, domain.ErrAccessReadOnly
		}
		if err != nil {
			return 0, car, err
		}
		buyer.CarLimit = domain.GuestCarLimit
	}
	car, err = source.copyTo(ctx, tx, s.IsPostgres(), buyer)
	if err != nil {
		return 0, domain.CarOption{}, err
	}
	if err = syncCover(ctx, tx, s.covers, car.ID, nil); err != nil {
		return 0, domain.CarOption{}, err
	}
	result, err = tx.ExecContext(ctx, `
		UPDATE cars SET archived_at = ?, updated_at = ?
		WHERE id = ? AND user_id = ? AND archived_at IS NULL`, now, now, source.id, source.owner)
	if err = checkDeleted(result, err); err != nil {
		return 0, domain.CarOption{}, err
	}
	if err = deleteInboundEmailDataTx(ctx, tx, source.id); err != nil {
		return 0, domain.CarOption{}, err
	}
	if err := tx.Commit(); err != nil {
		return 0, domain.CarOption{}, err
	}
	return buyerID, car, nil
}
