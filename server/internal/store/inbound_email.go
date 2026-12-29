package store

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/domain"
)

var (
	ErrInboundDraftClosed          = errors.New("inbound draft is no longer pending")
	ErrInboundDraftUndoUnavailable = errors.New("inbound draft confirmation cannot be undone")
)

const (
	BankNoticeSourceLabel   = "Уведомление банка"
	inboundConfirmOperation = "inbound_draft.confirm"
	inboundUndoWindow       = 15 * time.Minute
	inboundMatchDays        = 3
)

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
	ID               int64               `json:"id"`
	CarID            domain.CarID        `json:"carId"`
	CallbackToken    string              `json:"-"`
	Date             string              `json:"date"`
	AmountKopecks    domain.Kopecks      `json:"amountKopecks"`
	Category         domain.Category     `json:"category"`
	Merchant         string              `json:"merchant"`
	LitersMilli      *int64              `json:"-"`
	Comment          string              `json:"comment"`
	SourceLabel      string              `json:"sourceLabel"`
	Status           string              `json:"status"`
	ExpenseID        *int64              `json:"expenseId,omitempty"`
	CreatedAt        string              `json:"createdAt"`
	CandidateMatches []InboundDraftMatch `json:"candidateMatches,omitempty"`
}

func (draft InboundEmailDraft) Source() string {
	if draft.SourceLabel == BankNoticeSourceLabel {
		return "bank_notice"
	}
	return "email"
}

type InboundDraftMatch struct {
	ExpenseID     int64           `json:"expenseId"`
	Date          string          `json:"date"`
	Category      domain.Category `json:"category"`
	Description   string          `json:"description"`
	MerchantMatch bool            `json:"merchantMatch"`
	Ambiguous     bool            `json:"ambiguous"`
}

type InboundDraftConfirmOptions struct {
	Category      *domain.Category `json:"category,omitempty"`
	OdometerKm    *int64           `json:"odometerKm,omitempty"`
	LinkExpenseID *int64           `json:"linkExpenseId,omitempty"`
}

type InboundDraftConfirmation struct {
	Expense        domain.Expense
	Created        bool
	Replayed       bool
	ConfirmationID string
	UndoExpiresAt  *time.Time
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

func newInboundToken() (string, error) {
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
	input.SourceLabel = BankNoticeSourceLabel
	return s.createInboundDraft(ctx, input, now, false)
}

func (s *IntegrationRepo) createInboundDraft(ctx context.Context, input InboundEmailDraftInput, now time.Time, validateAlias bool) (InboundEmailDraft, bool, error) {
	callbackToken, err := newInboundToken()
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
	drafts, err := queryItems(ctx, s.DB, scanInboundEmailDraft, `
        SELECT `+inboundDraftColumns+` FROM inbound_email_drafts
        WHERE car_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 100`, s.scope.CarID)
	if err != nil || len(drafts) == 0 {
		return drafts, err
	}

	// Match the same pending set in one query and keep every amount/date match.
	rows, err := s.DB.QueryContext(ctx, `
  WITH pending AS (
   SELECT id, car_id, date, amount_kopecks FROM inbound_email_drafts
   WHERE car_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 100
  )
  SELECT p.id, e.id, e.entry_date, e.category, e.comment,
    COALESCE((SELECT b.merchant FROM bank_operations b
      WHERE b.car_id = e.car_id AND b.expense_id = e.id
      ORDER BY b.batch_id DESC, b.fingerprint LIMIT 1), '')
  FROM pending p JOIN expenses e ON e.car_id = p.car_id AND e.amount_kopecks = p.amount_kopecks
    AND e.refund_of_expense_id IS NULL
    AND abs(`+sqlDayDifference(s.isPG(), "e.entry_date", "p.date")+`) <= ?
  ORDER BY e.entry_date DESC, e.id DESC`, s.scope.CarID, inboundMatchDays)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	byID := make(map[int64]*InboundEmailDraft, len(drafts))
	for i := range drafts {
		byID[drafts[i].ID] = &drafts[i]
	}
	for rows.Next() {
		var draftID int64
		var match InboundDraftMatch
		var merchant string
		if err := rows.Scan(&draftID, &match.ExpenseID, &match.Date, &match.Category, &match.Description, &merchant); err != nil {
			return nil, err
		}
		draft := byID[draftID]
		if draft == nil {
			continue
		}
		if merchant != "" {
			match.Description = merchant
		}
		key := domain.BankMerchantKey(draft.Merchant)
		description := domain.BankMerchantKey(match.Description)
		match.MerchantMatch = key != "" && strings.Contains(" "+description+" ", " "+key+" ")
		draft.CandidateMatches = append(draft.CandidateMatches, match)
	}
	for i := range drafts {
		matches := drafts[i].CandidateMatches
		for j := range matches {
			matches[j].Ambiguous = len(matches) > 1
		}
	}
	return drafts, rows.Err()
}

func (s *AutomationRepo) DismissInboundDraft(ctx context.Context, id int64) error {
	return s.dismissInboundDraft(ctx, "id = ?", id)
}

func (s *AutomationRepo) DismissInboundDraftByToken(ctx context.Context, token string) error {
	return s.dismissInboundDraft(ctx, "callback_token = ?", token)
}

func (s *AutomationRepo) dismissInboundDraft(ctx context.Context, selector string, key any) error {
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

// ConfirmInboundDraft saves a pending draft as an expense. Replays return the same expense.
func (s *AutomationRepo) ConfirmInboundDraft(ctx context.Context, id int64) (domain.Expense, bool, error) {
	result, err := s.ReviewInboundDraft(ctx, id, InboundDraftConfirmOptions{})
	return result.Expense, result.Created && !result.Replayed, err
}

func (s *AutomationRepo) ConfirmInboundDraftByToken(ctx context.Context, token string) (domain.Expense, bool, error) {
	result, err := s.confirmInboundDraft(ctx, "callback_token = ?", token, InboundDraftConfirmOptions{})
	return result.Expense, result.Created && !result.Replayed, err
}

func (s *AutomationRepo) ReviewInboundDraft(ctx context.Context, id int64, options InboundDraftConfirmOptions) (InboundDraftConfirmation, error) {
	if id <= 0 {
		return InboundDraftConfirmation{}, &domain.ValidationError{Field: "draftId", Message: "Некорректный номер черновика."}
	}
	return s.confirmInboundDraft(ctx, "id = ?", id, options)
}

func (s *AutomationRepo) confirmInboundDraft(ctx context.Context, selector string, key any, options InboundDraftConfirmOptions) (InboundDraftConfirmation, error) {
	var result InboundDraftConfirmation
	if err := s.requireOwner(ctx); err != nil {
		return result, err
	}
	if options.Category != nil && !options.Category.Valid() {
		return result, &domain.ValidationError{Field: "category", Message: "Выберите категорию расхода."}
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return result, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return result, err
	}
	draft, err := scanInboundEmailDraft(tx.QueryRowContext(ctx, `
  SELECT `+inboundDraftColumns+` FROM inbound_email_drafts
  WHERE `+selector+` AND car_id = ? AND user_id = ?`, key, s.scope.CarID, s.scope.UserID))
	if errors.Is(err, sql.ErrNoRows) {
		return result, ErrNotFound
	}
	if err != nil {
		return result, err
	}

	receiptKey := strconv.FormatInt(draft.ID, 10)
	if draft.Status == "saved" && draft.ExpenseID != nil {
		result.Expense, err = s.inboundDraftExpense(ctx, tx, *draft.ExpenseID)
		if err != nil {
			return result, err
		}
		// Older receipts use the bare draft ID and have no Undo token.
		var storedKey, confirmedAt string
		err = tx.QueryRowContext(ctx, `
  SELECT idempotency_key, created, created_at FROM idempotency_receipts
  WHERE car_id = ? AND operation = ? AND (idempotency_key = ? OR idempotency_key LIKE ?) AND record_id = ?`,
			s.scope.CarID, inboundConfirmOperation, receiptKey, receiptKey+":%", *draft.ExpenseID).
			Scan(&storedKey, &result.Created, &confirmedAt)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return result, err
		}
		if errors.Is(err, sql.ErrNoRows) {
			// Confirmations made before review support always created the expense.
			result.Created = true
		}
		if _, token, ok := strings.Cut(storedKey, ":"); ok {
			result.ConfirmationID = token
			if confirmed, err := time.Parse(time.RFC3339Nano, confirmedAt); err == nil {
				expiresAt := confirmed.Add(inboundUndoWindow)
				result.UndoExpiresAt = &expiresAt
			}
		}
		result.Replayed = true
		return result, tx.Commit()
	}
	if draft.Status != "pending" {
		return result, ErrInboundDraftClosed
	}

	if options.LinkExpenseID != nil {
		if options.OdometerKm != nil {
			return result, &domain.ValidationError{Field: "odometerKm", Message: "Пробег можно указать при создании нового расхода."}
		}
		result.Expense, err = scanExpenseWithCount(tx.QueryRowContext(ctx, `
  SELECT `+expenseSelectCols(s.isPG())+` FROM expenses e
  WHERE e.car_id = ? AND e.id = ? AND e.refund_of_expense_id IS NULL AND e.amount_kopecks = ?
    AND abs(`+sqlDayDifference(s.isPG(), "e.entry_date", "CAST(? AS text)")+`) <= ?`,
			s.scope.CarID, *options.LinkExpenseID, draft.AmountKopecks, draft.Date, inboundMatchDays))
		if errors.Is(err, ErrNotFound) {
			return result, &domain.ValidationError{Field: "linkExpenseId", Message: "Расход не найден или изменился. Обновите список совпадений."}
		}
	} else {
		result.Expense, result.Created, err = s.createExpenseFromInboundDraft(ctx, tx, draft, options)
	}
	if err != nil {
		return result, err
	}
	if err := linkInboundDraftToExpense(ctx, tx, s.scope.CarID, s.scope.UserID, draft.ID, result.Expense.ID); err != nil {
		return result, err
	}
	payload, err := json.Marshal(options)
	if err != nil {
		return result, err
	}
	result.ConfirmationID, err = newInboundToken()
	if err != nil {
		return result, err
	}
	confirmed := time.Now().UTC()
	hash := sha256.Sum256(payload)
	if _, err := tx.ExecContext(ctx, `
  INSERT INTO idempotency_receipts (car_id, operation, idempotency_key, request_hash, record_id, created, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)`, s.scope.CarID, inboundConfirmOperation, receiptKey+":"+result.ConfirmationID,
		hash[:], result.Expense.ID, flagInt(result.Created), confirmed.Format(time.RFC3339Nano)); err != nil {
		return result, err
	}
	expiresAt := confirmed.Add(inboundUndoWindow)
	result.UndoExpiresAt = &expiresAt
	return result, tx.Commit()
}

func (s *AutomationRepo) inboundDraftExpense(ctx context.Context, tx *sql.Tx, id int64) (domain.Expense, error) {
	return scanExpenseWithCount(tx.QueryRowContext(ctx, `
  SELECT `+expenseSelectCols(s.isPG())+` FROM expenses e WHERE e.car_id = ? AND e.id = ?`, s.scope.CarID, id))
}

func (s *AutomationRepo) createExpenseFromInboundDraft(ctx context.Context, tx *sql.Tx, draft InboundEmailDraft, options InboundDraftConfirmOptions) (domain.Expense, bool, error) {
	category := draft.Category
	if options.Category != nil {
		category = *options.Category
	}
	comment := strings.TrimSpace(draft.Comment)
	if comment == "" {
		comment = strings.Join(nonEmpty(draft.SourceLabel, draft.Merchant), " · ")
	}
	expense := domain.Expense{
		Date: draft.Date, Category: category, Amount: draft.AmountKopecks, OdometerKm: options.OdometerKm,
		IsFullTank: true, Source: domain.Manual, Comment: comment,
	}
	if category == domain.Fuel {
		// A forwarded receipt does not say whether the tank was filled completely.
		expense.TankStatus = domain.TankUnknown
		expense.IsFullTank = false
		expense.LitersML = draft.LitersMilli
	}
	if err := checkImportedMileage(ctx, tx, s.scope.CarID, expense.Date, expense.OdometerKm); err != nil {
		return domain.Expense{}, false, err
	}
	return s.createExpenseWithTemplate(ctx, tx, expense, "", nil)
}

func (s *AutomationRepo) UndoInboundDraft(ctx context.Context, id int64, confirmationID string) error {
	if err := s.requireOwner(ctx); err != nil {
		return err
	}
	if confirmationID == "" {
		return ErrInboundDraftUndoUnavailable
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return err
	}
	var status string
	var expenseID *int64
	err = tx.QueryRowContext(ctx, `
  SELECT status, expense_id FROM inbound_email_drafts WHERE id = ? AND car_id = ? AND user_id = ?`,
		id, s.scope.CarID, s.scope.UserID).Scan(&status, &expenseID)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if status != "saved" || expenseID == nil {
		return ErrInboundDraftUndoUnavailable
	}
	var created bool
	var confirmedAt string
	receiptKey := strconv.FormatInt(id, 10) + ":" + confirmationID
	err = tx.QueryRowContext(ctx, `
  SELECT created, created_at FROM idempotency_receipts
  WHERE car_id = ? AND operation = ? AND idempotency_key = ? AND record_id = ?`,
		s.scope.CarID, inboundConfirmOperation, receiptKey, *expenseID).Scan(&created, &confirmedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrInboundDraftUndoUnavailable
	}
	if err != nil {
		return err
	}
	confirmed, err := time.Parse(time.RFC3339Nano, confirmedAt)
	if err != nil || !time.Now().Before(confirmed.Add(inboundUndoWindow)) {
		return ErrInboundDraftUndoUnavailable
	}
	if created {
		if err := s.deleteInboundDraftExpense(ctx, tx, id, *expenseID); err != nil {
			return err
		}
	}
	if _, err = tx.ExecContext(ctx, `UPDATE inbound_email_drafts SET status = 'pending', expense_id = NULL WHERE id = ?`, id); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `
  DELETE FROM idempotency_receipts WHERE car_id = ? AND operation = ? AND idempotency_key = ?`,
		s.scope.CarID, inboundConfirmOperation, receiptKey); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *AutomationRepo) deleteInboundDraftExpense(ctx context.Context, tx *sql.Tx, draftID, expenseID int64) error {
	if err := enqueueRecordWebhook(ctx, tx, s.scope.CarID, domain.WebhookEventExpenseDeleted, expenseID); err != nil {
		return err
	}
	var mileage *int64
	err := tx.QueryRowContext(ctx, `
  DELETE FROM expenses WHERE car_id = ?1 AND id = ?2 AND updated_at = created_at
  AND trip_id IS NULL AND NOT (`+expenseHasDependents+`)
  AND NOT (`+expenseHasRecurringConfirmation+`)
  AND NOT (`+expenseHasOutgoingLinks+`)
  AND NOT (`+expenseHasAttachments+`)
  AND NOT EXISTS (SELECT 1 FROM telegram_intake_batches WHERE car_id = ?1 AND expense_id = ?2)
  AND NOT EXISTS (SELECT 1 FROM bank_operations WHERE car_id = ?1 AND expense_id = ?2)
  AND NOT EXISTS (SELECT 1 FROM inbound_email_drafts WHERE car_id = ?1 AND expense_id = ?2 AND id <> ?3)
  AND NOT EXISTS (SELECT 1 FROM parking_sessions WHERE car_id = ?1 AND expense_id = ?2)
  AND NOT EXISTS (SELECT 1 FROM pilot_additional_payments WHERE car_id = ?1 AND expense_id = ?2)
  AND NOT EXISTS (SELECT 1 FROM mcp_import_rows WHERE car_id = ?1 AND expense_id = ?2)
  RETURNING odometer_km`, s.scope.CarID, expenseID, draftID).Scan(&mileage)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrInboundDraftUndoUnavailable
	}
	if err != nil || mileage == nil {
		return err
	}
	return reconcileOdometer(ctx, tx, s.scope.CarID)
}

func (s *ExpenseRepo) requirePendingInboundDraft(ctx context.Context, tx *sql.Tx, id int64) error {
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

func linkInboundDraftToExpense(ctx context.Context, tx *sql.Tx, carID domain.CarID, userID domain.UserID, id, expenseID int64) error {
	result, err := tx.ExecContext(ctx, `
		UPDATE inbound_email_drafts SET status = 'saved', expense_id = ?
		WHERE id = ? AND car_id = ? AND user_id = ? AND status = 'pending'`,
		expenseID, id, carID, userID)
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
	if _, err := tx.ExecContext(ctx, `DELETE FROM idempotency_receipts WHERE car_id = ? AND operation = ?`, carID, inboundConfirmOperation); err != nil {
		return err
	}
	for _, table := range []string{"car_inbound_emails", "inbound_email_drafts"} {
		if _, err := tx.ExecContext(ctx, `DELETE FROM `+table+` WHERE car_id = ?`, carID); err != nil {
			return err
		}
	}
	return nil
}

func archiveInboundEmailDataTx(ctx context.Context, tx *sql.Tx, carID domain.CarID) error {
	if _, err := tx.ExecContext(ctx, `DELETE FROM idempotency_receipts WHERE car_id = ? AND operation = ?`, carID, inboundConfirmOperation); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM car_inbound_emails WHERE car_id = ?`, carID); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `DELETE FROM inbound_email_drafts WHERE car_id = ? AND (status <> 'saved' OR expense_id IS NULL)`, carID)
	return err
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
