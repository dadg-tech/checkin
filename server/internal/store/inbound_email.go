package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"strings"
	"time"

	"checkin/server/internal/domain"
)

var ErrInboundDraftClosed = errors.New("inbound draft is no longer pending")

type InboundEmailAlias struct {
	CarID          domain.CarID `json:"-"`
	LocalPart      string       `json:"-"`
	CreatedAt      time.Time    `json:"createdAt"`
	LastReceivedAt *time.Time   `json:"lastReceivedAt,omitempty"`
}

type InboundEmailAliasTarget struct {
	CarID      domain.CarID
	UserID     domain.UserID
	CarName    string
	TelegramID int64
}

type InboundEmailDraft struct {
	ID            int64           `json:"id"`
	CarID         domain.CarID    `json:"carId"`
	CallbackToken string          `json:"-"`
	Date          string          `json:"date"`
	AmountKopecks domain.Kopecks  `json:"amountKopecks"`
	Category      domain.Category `json:"category"`
	Merchant      string          `json:"merchant"`
	LitersMilli   *int64          `json:"-"`
	Comment       string          `json:"comment"`
	SourceLabel   string          `json:"sourceLabel"`
	Status        string          `json:"status"`
	ExpenseID     *int64          `json:"expenseId,omitempty"`
	CreatedAt     string          `json:"createdAt"`
}

type InboundEmailDraftInput struct {
	CarID         domain.CarID
	UserID        domain.UserID
	LocalPart     string
	Fingerprint   string
	Date          string
	AmountKopecks domain.Kopecks
	Category      domain.Category
	Merchant      string
	LitersMilli   *int64
	Comment       string
	SourceLabel   string
}

func (s *IntegrationRepo) InboundEmailAlias(ctx context.Context, scope domain.CarScope) (InboundEmailAlias, error) {
	var alias InboundEmailAlias
	var created int64
	var last sql.NullInt64
	err := s.DB.QueryRowContext(ctx, `
		SELECT a.car_id, a.local_part, a.created_at, a.last_received_at
		FROM car_inbound_emails a JOIN cars c ON c.id = a.car_id
		WHERE a.car_id = ? AND c.user_id = ?`, scope.CarID, scope.UserID).
		Scan(&alias.CarID, &alias.LocalPart, &created, &last)
	if errors.Is(err, sql.ErrNoRows) {
		return InboundEmailAlias{}, ErrNotFound
	}
	if err != nil {
		return InboundEmailAlias{}, err
	}
	alias.CreatedAt = time.Unix(created, 0).UTC()
	if last.Valid {
		value := time.Unix(last.Int64, 0).UTC()
		alias.LastReceivedAt = &value
	}
	return alias, nil
}

func (s *IntegrationRepo) IssueInboundEmailAlias(ctx context.Context, scope domain.CarScope, localPart string, now time.Time) (InboundEmailAlias, error) {
	var created int64
	err := s.DB.QueryRowContext(ctx, `
		INSERT INTO car_inbound_emails (car_id, local_part, created_at, last_received_at)
		SELECT id, ?, ?, NULL FROM cars
		WHERE id = ? AND user_id = ? AND archived_at IS NULL AND currency = 'RUB'
		ON CONFLICT(car_id) DO UPDATE SET
		    local_part = excluded.local_part,
		    created_at = excluded.created_at,
		    last_received_at = NULL
		RETURNING created_at`, localPart, now.Unix(), scope.CarID, scope.UserID).Scan(&created)
	if errors.Is(err, sql.ErrNoRows) {
		return InboundEmailAlias{}, ErrNotFound
	}
	if err != nil {
		return InboundEmailAlias{}, err
	}
	return InboundEmailAlias{
		CarID:     scope.CarID,
		LocalPart: localPart,
		CreatedAt: time.Unix(created, 0).UTC(),
	}, nil
}

func (s *IntegrationRepo) RevokeInboundEmailAlias(ctx context.Context, scope domain.CarScope) error {
	_, err := s.DB.ExecContext(ctx, `
		DELETE FROM car_inbound_emails
		WHERE car_id = ? AND car_id IN (SELECT id FROM cars WHERE id = ? AND user_id = ?)`,
		scope.CarID, scope.CarID, scope.UserID)
	return err
}

func (s *IntegrationRepo) InboundEmailAliasByLocalPart(ctx context.Context, localPart string) (InboundEmailAliasTarget, error) {
	var target InboundEmailAliasTarget
	err := s.DB.QueryRowContext(ctx, `
		SELECT a.car_id, c.user_id, c.name, u.telegram_id
		FROM car_inbound_emails a
		JOIN cars c ON c.id = a.car_id
		JOIN users u ON u.id = c.user_id
		WHERE a.local_part = ? AND c.archived_at IS NULL AND c.currency = 'RUB' AND u.telegram_id > 0`, localPart).
		Scan(&target.CarID, &target.UserID, &target.CarName, &target.TelegramID)
	if errors.Is(err, sql.ErrNoRows) {
		return InboundEmailAliasTarget{}, ErrNotFound
	}
	return target, err
}

const inboundDraftColumns = `id, car_id, callback_token, date, amount_kopecks, category, merchant, liters_milli, comment, source_label, status, expense_id, created_at`

func newInboundCallbackToken() (string, error) {
	var random [16]byte
	if _, err := rand.Read(random[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(random[:]), nil
}

func scanInboundEmailDraft(row scanner) (InboundEmailDraft, error) {
	var draft InboundEmailDraft
	var liters, expense sql.NullInt64
	err := row.Scan(&draft.ID, &draft.CarID, &draft.CallbackToken, &draft.Date, &draft.AmountKopecks, &draft.Category,
		&draft.Merchant, &liters, &draft.Comment, &draft.SourceLabel, &draft.Status, &expense, &draft.CreatedAt)
	if err != nil {
		return draft, err
	}
	if liters.Valid {
		draft.LitersMilli = &liters.Int64
	}
	if expense.Valid {
		draft.ExpenseID = &expense.Int64
	}
	return draft, nil
}

// CreateInboundEmailDraft stores a pending draft from the active receipt email
// alias and stamps that alias as the last receiver.
func (s *IntegrationRepo) CreateInboundEmailDraft(ctx context.Context, input InboundEmailDraftInput, now time.Time) (InboundEmailDraft, bool, error) {
	return s.createInboundDraft(ctx, input, now, true)
}

// CreateBankNoticeDraft stores a pending draft from a bank notification
// without reading or updating any user email alias.
func (s *IntegrationRepo) CreateBankNoticeDraft(ctx context.Context, input InboundEmailDraftInput, now time.Time) (InboundEmailDraft, bool, error) {
	return s.createInboundDraft(ctx, input, now, false)
}

func (s *IntegrationRepo) createInboundDraft(ctx context.Context, input InboundEmailDraftInput, now time.Time, validateAlias bool) (InboundEmailDraft, bool, error) {
	callbackToken, err := newInboundCallbackToken()
	if err != nil {
		return InboundEmailDraft{}, false, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return InboundEmailDraft{}, false, err
	}
	defer tx.Rollback()

	if validateAlias {
		// Verify the exact address that received the message is still active and
		// update only that alias, so a rotation race cannot stamp the new address.
		result, err := tx.ExecContext(ctx, `
			UPDATE car_inbound_emails SET last_received_at = ?
			WHERE car_id = ? AND local_part = ? AND EXISTS (
				SELECT 1 FROM cars c
				WHERE c.id = car_inbound_emails.car_id AND c.user_id = ? AND c.archived_at IS NULL AND c.currency = 'RUB'
			)`, now.Unix(), input.CarID, input.LocalPart, input.UserID)
		if err != nil {
			return InboundEmailDraft{}, false, err
		}
		updated, err := result.RowsAffected()
		if err != nil {
			return InboundEmailDraft{}, false, err
		}
		if updated != 1 {
			return InboundEmailDraft{}, false, ErrNotFound
		}
	} else {
		var active int
		err := tx.QueryRowContext(ctx, `
			SELECT 1 FROM cars
			WHERE id = ? AND user_id = ? AND archived_at IS NULL AND currency = 'RUB'`,
			input.CarID, input.UserID).Scan(&active)
		if errors.Is(err, sql.ErrNoRows) {
			return InboundEmailDraft{}, false, ErrNotFound
		}
		if err != nil {
			return InboundEmailDraft{}, false, err
		}
	}
	draft := InboundEmailDraft{
		CarID:         input.CarID,
		CallbackToken: callbackToken,
		Date:          input.Date,
		AmountKopecks: input.AmountKopecks,
		Category:      input.Category,
		Merchant:      input.Merchant,
		LitersMilli:   input.LitersMilli,
		Comment:       input.Comment,
		SourceLabel:   input.SourceLabel,
		Status:        "pending",
		CreatedAt:     now.UTC().Format(time.RFC3339),
	}
	err = tx.QueryRowContext(ctx, `
		INSERT INTO inbound_email_drafts (
			car_id, user_id, callback_token, fingerprint, date, amount_kopecks, category, merchant,
			liters_milli, comment, source_label, status, expense_id, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?)
		ON CONFLICT(car_id, fingerprint) DO NOTHING
		RETURNING id`,
		input.CarID, input.UserID, callbackToken, input.Fingerprint, input.Date, input.AmountKopecks, input.Category,
		input.Merchant, input.LitersMilli, input.Comment, input.SourceLabel, draft.CreatedAt).Scan(&draft.ID)
	if errors.Is(err, sql.ErrNoRows) {
		existing, loadErr := scanInboundEmailDraft(tx.QueryRowContext(ctx, `
			SELECT `+inboundDraftColumns+` FROM inbound_email_drafts
			WHERE car_id = ? AND fingerprint = ?`, input.CarID, input.Fingerprint))
		if loadErr != nil {
			return InboundEmailDraft{}, false, loadErr
		}
		if commitErr := tx.Commit(); commitErr != nil {
			return InboundEmailDraft{}, false, commitErr
		}
		return existing, false, nil
	}
	if err != nil {
		return InboundEmailDraft{}, false, err
	}
	if err := tx.Commit(); err != nil {
		return InboundEmailDraft{}, false, err
	}
	return draft, true, nil
}

func (s *AutomationRepo) InboundEmailDrafts(ctx context.Context) ([]InboundEmailDraft, error) {
	if err := s.requireOwner(ctx); err != nil {
		return nil, err
	}
	return queryItems(ctx, s.DB, scanInboundEmailDraft, `
		SELECT `+inboundDraftColumns+` FROM inbound_email_drafts
		WHERE car_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 100`, s.scope.CarID)
}

func (s *AutomationRepo) DismissInboundDraft(ctx context.Context, id int64) error {
	return s.dismissInboundDraft(ctx, "id = ?", id)
}

func (s *AutomationRepo) DismissInboundDraftByToken(ctx context.Context, token string) error {
	return s.dismissInboundDraft(ctx, "callback_token = ?", token)
}

func (s *carCore) dismissInboundDraft(ctx context.Context, selector string, key any) error {
	if err := s.requireOwner(ctx); err != nil {
		return err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := s.lockCarForWrite(ctx, tx); err != nil {
		return err
	}
	var id int64
	var status string
	err = tx.QueryRowContext(ctx, `
		SELECT id, status FROM inbound_email_drafts
		WHERE `+selector+` AND car_id = ? AND user_id = ?`, key, s.scope.CarID, s.scope.UserID).Scan(&id, &status)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if status == "pending" {
		if _, err := tx.ExecContext(ctx, `
			UPDATE inbound_email_drafts SET status = 'dismissed'
			WHERE id = ? AND car_id = ? AND user_id = ? AND status = 'pending'`,
			id, s.scope.CarID, s.scope.UserID); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// ConfirmInboundDraft saves a pending draft as an expense in the same
// transaction. Repeating the call returns the original expense.
func (s *AutomationRepo) ConfirmInboundDraft(ctx context.Context, id int64) (domain.Expense, bool, error) {
	return s.confirmInboundDraft(ctx, "id = ?", id)
}

func (s *AutomationRepo) ConfirmInboundDraftByToken(ctx context.Context, token string) (domain.Expense, bool, error) {
	return s.confirmInboundDraft(ctx, "callback_token = ?", token)
}

func (s *carCore) confirmInboundDraft(ctx context.Context, selector string, key any) (domain.Expense, bool, error) {
	if err := s.requireOwner(ctx); err != nil {
		return domain.Expense{}, false, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.Expense{}, false, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.Expense{}, false, err
	}
	var id int64
	var draft InboundEmailDraft
	var status string
	var liters, expenseID sql.NullInt64
	err = tx.QueryRowContext(ctx, `
		SELECT id, car_id, date, amount_kopecks, category, merchant, liters_milli,
		       comment, source_label, status, expense_id, created_at
		FROM inbound_email_drafts
		WHERE `+selector+` AND car_id = ? AND user_id = ?`, key, s.scope.CarID, s.scope.UserID).
		Scan(&id, &draft.CarID, &draft.Date, &draft.AmountKopecks, &draft.Category, &draft.Merchant,
			&liters, &draft.Comment, &draft.SourceLabel, &status, &expenseID, &draft.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Expense{}, false, ErrNotFound
	}
	if err != nil {
		return domain.Expense{}, false, err
	}
	draft.ID = id
	if status == "saved" && expenseID.Valid {
		existing, err := scanExpenseWithCount(tx.QueryRowContext(ctx, `
			SELECT `+expenseSelectCols(s.isPG())+` FROM expenses e
			WHERE e.car_id = ? AND e.id = ?`, s.scope.CarID, expenseID.Int64))
		if err != nil {
			return domain.Expense{}, false, err
		}
		return existing, false, tx.Commit()
	}
	if status != "pending" {
		return domain.Expense{}, false, ErrInboundDraftClosed
	}
	comment := strings.TrimSpace(draft.Comment)
	if comment == "" {
		comment = strings.TrimSpace(strings.Join(nonEmpty(draft.SourceLabel, draft.Merchant), " · "))
	}
	expense := domain.Expense{
		Date:       draft.Date,
		Category:   draft.Category,
		Amount:     draft.AmountKopecks,
		IsFullTank: true,
		Source:     domain.Manual,
		Comment:    comment,
	}
	if draft.Category == domain.Fuel {
		// An OFD receipt does not say whether the tank was filled completely.
		expense.TankStatus = domain.TankUnknown
		expense.IsFullTank = false
		if liters.Valid {
			value := liters.Int64
			expense.LitersML = &value
		}
	}
	saved, created, err := s.createExpenseWithTemplate(ctx, tx, expense, "", nil)
	if err != nil {
		return domain.Expense{}, false, err
	}
	if err := s.linkInboundDraftToExpense(ctx, tx, id, saved.ID); err != nil {
		return domain.Expense{}, false, err
	}
	if err := tx.Commit(); err != nil {
		return domain.Expense{}, false, err
	}
	return saved, created, nil
}

func (s *carCore) requirePendingInboundDraft(ctx context.Context, tx *sql.Tx, id int64) error {
	if err := s.requireOwner(ctx); err != nil {
		return err
	}
	var status string
	err := tx.QueryRowContext(ctx, `
		SELECT status FROM inbound_email_drafts WHERE id = ? AND car_id = ? AND user_id = ?
	`, id, s.scope.CarID, s.scope.UserID).Scan(&status)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if status != "pending" {
		return ErrInboundDraftClosed
	}
	return nil
}

func (s *carCore) linkInboundDraftToExpense(ctx context.Context, tx *sql.Tx, id, expenseID int64) error {
	result, err := tx.ExecContext(ctx, `
		UPDATE inbound_email_drafts SET status = 'saved', expense_id = ?
		WHERE id = ? AND car_id = ? AND user_id = ? AND status = 'pending'`,
		expenseID, id, s.scope.CarID, s.scope.UserID)
	if err != nil {
		return err
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected != 1 {
		return ErrInboundDraftClosed
	}
	return nil
}

// deleteInboundEmailDataTx removes a car's inbound address and drafts.
func deleteInboundEmailDataTx(ctx context.Context, tx *sql.Tx, carID domain.CarID) error {
	for _, table := range []string{"car_inbound_emails", "inbound_email_drafts"} {
		if _, err := tx.ExecContext(ctx, `DELETE FROM `+table+` WHERE car_id = ?`, carID); err != nil {
			return err
		}
	}
	return nil
}

func nonEmpty(values ...string) []string {
	out := make([]string, 0, len(values))
	for _, value := range values {
		if trimmed := strings.TrimSpace(value); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}
