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

func (s *SharingRepo) HistoryTransferState(ctx context.Context, ownerID domain.UserID, carID domain.CarID) (active, legacy bool, err error) {
	if err = s.checkTransferOwner(ctx, ownerID, carID); err != nil {
		return false, false, err
	}
	err = s.DB.QueryRowContext(ctx, `
		SELECT COUNT(*) > 0, COUNT(*) FILTER (WHERE recipient_id IS NULL) > 0
		FROM history_transfers WHERE car_id = ? AND expires_at > ?`, carID, time.Now().Unix()).Scan(&active, &legacy)
	return active, legacy, err
}

func (s *SharingRepo) CreateHistoryTransfer(ctx context.Context, ownerID domain.UserID, carID domain.CarID) (string, error) {
	return s.createHistoryTransfer(ctx, ownerID, carID, nil)
}

func (s *SharingRepo) createHistoryTransfer(ctx context.Context, ownerID domain.UserID, carID domain.CarID, input *HistorySelectionInput) (string, error) {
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
	var recipient, selection any
	if input != nil {
		payload, err := historySelection(ctx, tx, s.IsPostgres(), carID, *input)
		if err != nil {
			return "", err
		}
		recipient, selection = input.RecipientID, payload
	} else if err := requireTechnicalHistory(ctx, tx, s.IsPostgres(), carID); err != nil {
		return "", err
	}
	digest := sha256.Sum256([]byte(token))
	result, err := tx.ExecContext(ctx, `
		INSERT INTO history_transfers (car_id, digest, expires_at, recipient_id, selection)
		SELECT id, ?, ?, ?, ? FROM cars WHERE id = ? AND user_id = ? AND archived_at IS NULL
		ON CONFLICT (car_id) DO UPDATE SET digest = excluded.digest, expires_at = excluded.expires_at,
			recipient_id = excluded.recipient_id, selection = excluded.selection
		WHERE history_transfers.accepted_at IS NULL`, digest[:], time.Now().Add(historyTransferTTL).Unix(), recipient, selection, carID, ownerID)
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
	result, err := s.DB.ExecContext(ctx, `
		DELETE FROM history_transfers WHERE car_id = ? AND accepted_at IS NULL AND expires_at > ?`, carID, time.Now().Unix())
	return checkDeleted(result, err)
}

type historyVehicle struct {
	id         domain.CarID
	owner      domain.UserID
	recipient  domain.UserID
	selection  string
	expiresAt  int64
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
		SELECT c.id, c.user_id, c.name, c.spec, c.vin, c.plate, COALESCE(t.recipient_id, 0), COALESCE(t.selection, ''), t.expires_at
		FROM history_transfers t JOIN cars c ON c.id = t.car_id
		WHERE t.digest = ? AND t.expires_at > ? AND c.archived_at IS NULL`, digest[:], time.Now().Unix()).
		Scan(&car.id, &car.owner, &car.name, &car.spec, &vin, &plate, &car.recipient, &car.selection, &car.expiresAt)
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
// refreshed before acceptance.
func (s *SharingRepo) HistoryTransferOwnerID(ctx context.Context, token string, buyerID domain.UserID) (domain.UserID, error) {
	car, err := lookupHistoryTransfer(ctx, s.DB, token)
	if err == nil && car.recipient != 0 && car.recipient != buyerID {
		return 0, ErrNotFound
	}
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
	if source.recipient != 0 && source.recipient != buyerID {
		return 0, car, ErrNotFound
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
	// A previously issued link cannot authorize a transfer after the seller loses write access.
	seller, err := s.queryUser(ctx, tx, source.owner)
	if err != nil {
		return 0, car, err
	}
	if !seller.Access.AllowsWrite() {
		return 0, car, domain.ErrAccessReadOnly
	}
	if source.recipient == 0 {
		if err := requireTechnicalHistory(ctx, tx, s.IsPostgres(), source.id); err != nil {
			return 0, car, err
		}
	}
	now := domain.Timestamp()
	digest := sha256.Sum256([]byte(token))
	// Claim this version of the offer before writing to the buyer's garage.
	result, err := tx.ExecContext(ctx, `
		UPDATE history_transfers SET digest = NULL, expires_at = NULL, accepted_at = ?
		WHERE car_id = ? AND digest = ? AND accepted_at IS NULL AND expires_at > ?`, now, source.id, digest[:], time.Now().Unix())
	if err = checkDeleted(result, err); err != nil {
		return 0, car, err
	}
	buyer, err := s.queryUser(ctx, tx, buyerID)
	if err != nil {
		return 0, car, err
	}
	if !buyer.Access.AllowsWrite() && source.recipient != 0 {
		return 0, car, domain.ErrAccessReadOnly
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
	if source.recipient != 0 {
		car, err = source.copySelection(ctx, tx, buyer)
	} else {
		car, err = source.copyTo(ctx, tx, s.IsPostgres(), buyer)
	}
	if err != nil {
		return 0, domain.CarOption{}, err
	}
	if err = syncCover(ctx, tx, s.covers, car.ID, nil); err != nil {
		return 0, domain.CarOption{}, err
	}
	if source.recipient != 0 {
		if _, err := tx.ExecContext(ctx, "DELETE FROM history_transfers WHERE car_id = ?", source.id); err != nil {
			return 0, domain.CarOption{}, err
		}
		return buyerID, car, tx.Commit()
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
