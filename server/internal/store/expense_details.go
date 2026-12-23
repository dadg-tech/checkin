package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"checkin/server/internal/domain"
)

func encodeExpenseLineItems(items []domain.ExpenseLineItem) (string, error) {
	if items == nil {
		items = []domain.ExpenseLineItem{}
	}
	raw, err := json.Marshal(items)
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

func decodeExpenseLineItems(raw string) ([]domain.ExpenseLineItem, error) {
	items := []domain.ExpenseLineItem{}
	if raw == "" || raw == "[]" {
		return items, nil
	}
	if err := json.Unmarshal([]byte(raw), &items); err != nil {
		return nil, err
	}
	if items == nil {
		items = []domain.ExpenseLineItem{}
	}
	return items, nil
}

func decodeExpenseLinksRaw(raw string) ([]domain.ExpenseLink, error) {
	links := []domain.ExpenseLink{}
	if raw == "" || raw == "[]" {
		return links, nil
	}
	if err := json.Unmarshal([]byte(raw), &links); err != nil {
		return nil, err
	}
	if links == nil {
		links = []domain.ExpenseLink{}
	}
	return links, nil
}

func decodeExpenseExtras(e *domain.Expense, tankStatus, datePrecision, subcategory, lineItems string,
	refundOf sql.NullInt64, refundReason string, external sql.NullString, links string) error {
	if tankStatus == "" {
		if e.IsFullTank {
			tankStatus = string(domain.TankFull)
		} else {
			tankStatus = string(domain.TankPartial)
		}
	}
	e.TankStatus = domain.TankStatus(tankStatus)
	e.IsFullTank = e.TankStatus == domain.TankFull
	if datePrecision == "" {
		datePrecision = string(domain.DateDay)
	}
	e.DatePrecision = domain.DatePrecision(datePrecision)
	e.Subcategory = subcategory
	items, err := decodeExpenseLineItems(lineItems)
	if err != nil {
		return err
	}
	e.LineItems = items
	if refundOf.Valid {
		id := refundOf.Int64
		e.RefundOfExpenseID = &id
	}
	e.RefundReason = refundReason
	e.IsRefund = e.RefundOfExpenseID != nil
	if external.Valid && external.String != "" {
		value := external.String
		e.ExternalTransactionID = &value
	} else {
		e.ExternalTransactionID = nil
	}
	parsedLinks, err := decodeExpenseLinksRaw(links)
	if err != nil {
		return err
	}
	e.Links = parsedLinks
	return nil
}

func (s *CarStore) validateExpenseRefs(ctx context.Context, tx *sql.Tx, e *domain.Expense) error {
	if err := s.checkCurrency(ctx, tx, e.LedgerCurrency); err != nil {
		return err
	}
	carID := s.scope.CarID
	if e.ExternalTransactionID != nil && *e.ExternalTransactionID != "" {
		var existing int64
		err := tx.QueryRowContext(ctx, `
			SELECT id FROM expenses WHERE car_id = ? AND source = ? AND external_transaction_id = ? AND id <> ?`,
			carID, e.Source, *e.ExternalTransactionID, e.ID).Scan(&existing)
		if err == nil {
			return &domain.ValidationError{Field: "externalTransactionId", Message: "Операция из этого источника уже записана."}
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
	}
	if e.RefundOfExpenseID != nil {
		var originalAmount domain.Kopecks
		var originalRefund sql.NullInt64
		err := tx.QueryRowContext(ctx, `
			SELECT amount_kopecks, refund_of_expense_id FROM expenses WHERE car_id = ? AND id = ?`,
			carID, *e.RefundOfExpenseID).Scan(&originalAmount, &originalRefund)
		if errors.Is(err, sql.ErrNoRows) {
			return &domain.ValidationError{Field: "refundOfExpenseId", Message: "Исходный расход не найден."}
		}
		if err != nil {
			return err
		}
		if err := s.requireAuthor(ctx, tx, "expenses", *e.RefundOfExpenseID); err != nil {
			return err
		}
		if originalRefund.Valid {
			return &domain.ValidationError{Field: "refundOfExpenseId", Message: "Возврат нельзя привязать к другому возврату."}
		}
		if *e.RefundOfExpenseID == e.ID {
			return &domain.ValidationError{Field: "refundOfExpenseId", Message: "Возврат не может ссылаться на себя."}
		}
		if e.Amount > originalAmount {
			return &domain.ValidationError{Field: "amountKopecks", Message: "Сумма возврата не может превышать сумму исходного расхода."}
		}
		var already domain.Kopecks
		if err := tx.QueryRowContext(ctx, `
			SELECT COALESCE(SUM(amount_kopecks), 0) FROM expenses
			WHERE car_id = ? AND refund_of_expense_id = ? AND id <> ?`,
			carID, *e.RefundOfExpenseID, e.ID).Scan(&already); err != nil {
			return err
		}
		if e.Amount > originalAmount-already {
			return &domain.ValidationError{Field: "amountKopecks", Message: "Сумма возвратов превышает сумму исходного расхода."}
		}
	}
	if e.ID != 0 {
		var refunded domain.Kopecks
		if err := tx.QueryRowContext(ctx, `SELECT COALESCE(SUM(amount_kopecks),0) FROM expenses WHERE car_id=? AND refund_of_expense_id=?`, carID, e.ID).Scan(&refunded); err != nil {
			return err
		}
		if refunded > 0 && (refunded > e.Amount || e.RefundOfExpenseID != nil) {
			return &domain.ValidationError{Field: "amountKopecks", Message: "Проверьте сумму и связанные возвраты."}
		}
	}
	for _, link := range e.Links {
		var query string
		var id any = link.TargetID
		switch link.TargetType {
		case "line_item":
			if link.TargetID < 1 || link.TargetID > int64(len(e.LineItems)) {
				return &domain.ValidationError{Field: "links", Message: "Позиция расхода для связи не найдена."}
			}
			continue
		case "external":
			continue
		case "expense":
			if link.TargetID == e.ID {
				return &domain.ValidationError{Field: "links", Message: "Расход не может ссылаться сам на себя."}
			}
			query = "SELECT created_by_user_id FROM expenses WHERE car_id=? AND id=?"
		case "service_log":
			query = "SELECT created_by_user_id FROM service_logs WHERE car_id=? AND id=?"
		case "document":
			query = "SELECT created_by_user_id FROM service_logs WHERE car_id=? AND id=? AND kind='document'"
		case "work_order":
			query = "SELECT created_by_user_id FROM work_orders WHERE car_id=? AND expense_id=?"
		case "attachment":
			query = "SELECT created_by_user_id FROM attachments WHERE car_id=? AND id=? AND deleted_at IS NULL"
		case "supply":
			query = "SELECT NULL FROM supplies WHERE car_id=? AND id=?"
		case "inspection":
			query = "SELECT NULL FROM inspections WHERE car_id=? AND id=?"
		case "symptom":
			query = "SELECT NULL FROM symptoms WHERE car_id=? AND id=?"
		case "part":
			id = link.TargetKey
			query = `SELECT sl.created_by_user_id FROM installed_parts p
				JOIN service_logs sl ON sl.car_id=p.car_id AND sl.id=p.service_log_id
				WHERE p.car_id=? AND p.id=?`
		case "tire_set":
			id = link.TargetKey
			query = "SELECT NULL FROM tire_sets WHERE car_id=? AND season=?"
		default:
			return &domain.ValidationError{Field: "links", Message: "Неизвестный тип связи."}
		}
		var author sql.NullInt64
		err := tx.QueryRowContext(ctx, query, carID, id).Scan(&author)
		if errors.Is(err, sql.ErrNoRows) {
			return &domain.ValidationError{Field: "links", Message: "Связанная запись на этой машине не найдена."}
		}
		if err != nil {
			return err
		}
		if err := s.requireRecordAuthor(author); err != nil {
			return err
		}
	}
	return nil
}

func replaceExpenseLinks(ctx context.Context, tx *sql.Tx, carID domain.CarID, expenseID int64, links []domain.ExpenseLink, now string) error {
	if _, err := tx.ExecContext(ctx, `DELETE FROM expense_links WHERE car_id = ? AND expense_id = ?`, carID, expenseID); err != nil {
		return err
	}
	for _, link := range links {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO expense_links(car_id, expense_id, link_type, target_type, target_id, target_key, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?)`,
			carID, expenseID, link.Type, link.TargetType, link.TargetID, link.TargetKey, now); err != nil {
			return err
		}
	}
	return nil
}

func (s *CarStore) requireIncomingLinkAuthors(ctx context.Context, tx *sql.Tx, target string, id int64) error {
	if s.scope.Role != string(domain.RoleEditor) {
		return nil
	}
	var forbidden bool
	err := tx.QueryRowContext(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM expense_links l
			JOIN expenses e ON e.car_id = l.car_id AND e.id = l.expense_id
			WHERE l.car_id = ?1 AND e.created_by_user_id IS DISTINCT FROM ?2 AND (
				(l.target_id = ?4 AND (l.target_type = ?3
					OR (?3 = 'expense' AND l.target_type = 'work_order')
					OR (?3 = 'service_log' AND l.target_type = 'document')))
				OR (l.target_type = 'attachment' AND EXISTS (
					SELECT 1 FROM attachments a WHERE a.car_id = l.car_id AND a.id = l.target_id
					  AND ((?3 = 'expense' AND a.expense_id = ?4) OR (?3 = 'service_log' AND a.service_log_id = ?4))
				))
			)
		)`, s.scope.CarID, s.scope.ActorID, target, id).Scan(&forbidden)
	if err != nil {
		return err
	}
	if forbidden {
		return ErrRecordForbidden
	}
	return nil
}
