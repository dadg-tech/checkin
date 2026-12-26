package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"checkin/server/internal/domain"
)

var ErrTripSplitConflict = errors.New("trip split or expenses changed")

// Participant numbers are one-based positions in this trip's guest list.
// They never grant garage access or change an expense's original author.
type TripPayment struct {
	ExpenseID int64 `json:"expenseId"`
	Payer     int   `json:"payer"`
	Shares    []int `json:"shares"`
}

type TripSplit struct {
	Participants []string      `json:"participants"`
	Payments     []TripPayment `json:"payments"`
}

type TripSplitInput struct {
	TripSplit
	Revision string `json:"revision"`
}

type TripSplitExpense struct {
	ID       int64           `json:"id"`
	Date     string          `json:"date"`
	Category domain.Category `json:"category"`
	Amount   domain.Kopecks  `json:"amountKopecks"`
	Comment  string          `json:"comment"`
}

type TripSplitReport struct {
	TripSplitInput
	Expenses []TripSplitExpense `json:"expenses"`
}

func (report *TripSplitReport) setRevision() error {
	// Include the journal snapshot. Otherwise a concurrently edited amount could
	// silently change which transfers the organiser just approved.
	raw, err := json.Marshal(struct {
		TripSplit
		Expenses []TripSplitExpense
	}{report.TripSplit, report.Expenses})
	if err != nil {
		return err
	}
	hash := sha256.Sum256(raw)
	report.Revision = hex.EncodeToString(hash[:])
	return nil
}

func (split TripSplit) validate(eligible map[int64]bool) error {
	n := len(split.Participants)
	if split.Participants == nil || n == 1 || n > 20 {
		return &domain.ValidationError{Field: "participants", Message: "Укажите от 2 до 20 участников или очистите список."}
	}
	names := make(map[string]bool)
	for i, name := range split.Participants {
		name = strings.TrimSpace(name)
		key := strings.ToLower(name)
		if name == "" || utf8.RuneCountInString(name) > 40 || names[key] ||
			strings.IndexFunc(name, unicode.IsControl) >= 0 {
			return &domain.ValidationError{Field: "participants", Message: "Укажите разные имена длиной до 40 символов."}
		}
		names[key] = true
		split.Participants[i] = name
	}
	if split.Payments == nil {
		return &domain.ValidationError{Field: "payments", Message: "Передайте список общих расходов."}
	}
	for _, payment := range split.Payments {
		if !eligible[payment.ExpenseID] {
			return &domain.ValidationError{Field: "payments", Message: "Выберите расходы этой поездки без повторов."}
		}
		delete(eligible, payment.ExpenseID)
		if payment.Payer < 1 || payment.Payer > n || len(payment.Shares) == 0 {
			return &domain.ValidationError{Field: "payments", Message: "Укажите, кто платил и на кого делить расход."}
		}
		seen := make([]bool, n+1)
		for _, person := range payment.Shares {
			if person < 1 || person > n || seen[person] {
				return &domain.ValidationError{Field: "payments", Message: "Проверьте участников расхода."}
			}
			seen[person] = true
		}
		slices.Sort(payment.Shares)
	}
	return nil
}

// TripSplit reads the current split or replaces the trip's organisation details.
// Journal entries are read-only references, even for an expense entered by another driver.
func (s *CarRepo) TripSplit(ctx context.Context, id int64, input *TripSplitInput) (TripSplitReport, error) {
	var report TripSplitReport
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: input == nil})
	if err != nil {
		return report, err
	}
	defer tx.Rollback()
	if input != nil {
		if err = s.requireActiveCarTx(ctx, tx); err != nil {
			return report, err
		}
		if err = s.requireAuthor(ctx, tx, "trips", id); err != nil {
			return report, err
		}
	}
	row, err := scanTrip(tx.QueryRowContext(ctx, tripSelect(s.isPG())+" AND t.id = ?", s.scope.CarID, id))
	if err != nil {
		return report, err
	}
	_, rows, err := s.tripExpenseRows(ctx, tx, row, time.Now(), "e.id, e.entry_date, e.category, e.amount_kopecks, e.comment, e.refund_of_expense_id", "e.entry_date DESC, e.id DESC")
	if err != nil {
		return report, err
	}
	defer rows.Close()
	expenses := []TripSplitExpense{}
	originals := make(map[int64]int)
	type refund struct {
		index      int
		originalID int64
	}
	var refunds []refund
	for rows.Next() {
		var expense TripSplitExpense
		var refundOf sql.NullInt64
		if err = rows.Scan(&expense.ID, &expense.Date, &expense.Category, &expense.Amount, &expense.Comment, &refundOf); err != nil {
			return report, err
		}
		if refundOf.Valid {
			refunds = append(refunds, refund{index: len(expenses), originalID: refundOf.Int64})
		} else {
			originals[expense.ID] = len(expenses)
		}
		expenses = append(expenses, expense)
	}
	if err = rows.Err(); err != nil {
		return report, err
	}

	// Keep a refund as a separate credit only if its original isn't in this trip.
	for _, refund := range refunds {
		credit := &expenses[refund.index]
		if i, ok := originals[refund.originalID]; ok {
			expenses[i].Amount -= credit.Amount
			credit.Amount = 0
		} else {
			credit.Amount = -credit.Amount
		}
	}

	report.Expenses = expenses[:0]
	eligible := make(map[int64]bool)
	for _, expense := range expenses {
		if expense.Amount != 0 {
			report.Expenses = append(report.Expenses, expense)
			eligible[expense.ID] = true
		}
	}

	var data string
	if err = tx.QueryRowContext(ctx, "SELECT split_json FROM trips WHERE car_id = ? AND id = ?", s.scope.CarID, id).Scan(&data); err != nil {
		return report, err
	}
	if err = json.Unmarshal([]byte(data), &report.TripSplit); err != nil {
		return report, err
	}
	// Drop allocations for expenses that are no longer eligible for the trip.
	report.Payments = slices.DeleteFunc(report.Payments, func(payment TripPayment) bool { return !eligible[payment.ExpenseID] })
	if err = report.setRevision(); err != nil {
		return report, err
	}
	if input == nil {
		return report, nil
	}
	if input.Revision != report.Revision {
		return report, ErrTripSplitConflict
	}
	if err = input.validate(eligible); err != nil {
		return report, err
	}
	raw, err := json.Marshal(input.TripSplit)
	if err != nil {
		return report, err
	}
	if _, err = tx.ExecContext(ctx, "UPDATE trips SET split_json = ? WHERE car_id = ? AND id = ?", string(raw), s.scope.CarID, id); err != nil {
		return report, err
	}
	report.TripSplit = input.TripSplit
	if err = report.setRevision(); err != nil {
		return report, err
	}
	return report, tx.Commit()
}
