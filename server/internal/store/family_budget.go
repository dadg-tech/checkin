package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"sort"

	"checkin/server/internal/domain"
)

// FamilyBudget returns the stored shared budget for this car, or an equal-split
// default when no budget has been saved yet.
func (s *FamilyRepo) FamilyBudget(ctx context.Context) (domain.FamilyBudget, error) {
	budget := domain.FamilyBudget{CarID: s.scope.CarID, SplitMode: domain.FamilySplitEqual}
	currency, err := s.currency(ctx, s.DB)
	if err != nil {
		return domain.FamilyBudget{}, err
	}
	budget.Currency = currency
	var shares string
	err = s.DB.QueryRowContext(ctx, `
		SELECT monthly_limit_minor, split_mode, custom_shares_json, currency, updated_at
		FROM car_family_budgets WHERE car_id = ?`, s.scope.CarID).
		Scan(&budget.MonthlyLimitMinor, &budget.SplitMode, &shares, &budget.Currency, &budget.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		budget.CustomShares = map[domain.UserID]int{}
		return budget, nil
	}
	if err != nil {
		return domain.FamilyBudget{}, err
	}
	if shares != "" {
		if err := json.Unmarshal([]byte(shares), &budget.CustomShares); err != nil {
			return domain.FamilyBudget{}, err
		}
	}
	if budget.CustomShares == nil {
		budget.CustomShares = map[domain.UserID]int{}
	}
	return budget, nil
}

func (s *FamilyRepo) SaveFamilyBudget(ctx context.Context, input domain.FamilyBudgetInput) (domain.FamilyBudget, error) {
	mode := input.SplitMode
	if mode == "" {
		mode = domain.FamilySplitEqual
	}
	budget := domain.FamilyBudget{
		CarID: s.scope.CarID, MonthlyLimitMinor: input.MonthlyLimitMinor,
		SplitMode: mode, CustomShares: map[domain.UserID]int{},
	}
	if mode == domain.FamilySplitCustom {
		for id, bps := range input.CustomShares {
			budget.CustomShares[id] = bps
		}
	}

	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.FamilyBudget{}, err
	}
	defer tx.Rollback()
	if err := s.requireActiveOwnerTx(ctx, tx); err != nil {
		return domain.FamilyBudget{}, err
	}
	participants := []domain.UserID{s.scope.UserID}
	rows, err := tx.QueryContext(ctx, `
		SELECT member_user_id FROM car_members
		WHERE owner_user_id = ? AND car_id = ? AND revoked_at IS NULL`,
		s.scope.UserID, s.scope.CarID)
	if err != nil {
		return domain.FamilyBudget{}, err
	}
	for rows.Next() {
		var id domain.UserID
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return domain.FamilyBudget{}, err
		}
		participants = append(participants, id)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return domain.FamilyBudget{}, err
	}
	rows.Close()
	if err := domain.ValidateFamilyBudget(budget, participants); err != nil {
		return domain.FamilyBudget{}, err
	}
	currency, err := s.currency(ctx, tx)
	if err != nil {
		return domain.FamilyBudget{}, err
	}
	budget.Currency = currency
	budget.UpdatedAt = domain.Timestamp()
	encoded, err := json.Marshal(budget.CustomShares)
	if err != nil {
		return domain.FamilyBudget{}, err
	}
	_, err = tx.ExecContext(ctx, `
		INSERT INTO car_family_budgets
			(car_id, monthly_limit_minor, split_mode, custom_shares_json, currency, updated_at)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT (car_id) DO UPDATE SET
			monthly_limit_minor = excluded.monthly_limit_minor,
			split_mode = excluded.split_mode,
			custom_shares_json = excluded.custom_shares_json,
			currency = excluded.currency,
			updated_at = excluded.updated_at`,
		budget.CarID, budget.MonthlyLimitMinor, budget.SplitMode, string(encoded), budget.Currency, budget.UpdatedAt)
	if err != nil {
		return domain.FamilyBudget{}, err
	}
	if err := tx.Commit(); err != nil {
		return domain.FamilyBudget{}, err
	}
	return budget, nil
}

func (s *FamilyRepo) FamilySettlement(ctx context.Context, from, to string) (domain.FamilySettlement, error) {
	if err := domain.ValidateDate("from", from); err != nil {
		return domain.FamilySettlement{}, err
	}
	if err := domain.ValidateDate("to", to); err != nil {
		return domain.FamilySettlement{}, err
	}
	if from > to {
		return domain.FamilySettlement{}, &domain.ValidationError{Field: "from", Message: "Начало периода не может быть позже конца."}
	}
	budget, err := s.FamilyBudget(ctx)
	if err != nil {
		return domain.FamilySettlement{}, err
	}

	participants := make([]domain.SettlementParticipant, 0)
	seen := make(map[domain.UserID]bool)
	rows, err := s.DB.QueryContext(ctx, `
		SELECT u.id, u.display_name FROM cars c JOIN users u ON u.id = c.user_id WHERE c.id = ?1
		UNION
		SELECT u.id, u.display_name FROM car_members m JOIN users u ON u.id = m.member_user_id
		WHERE m.owner_user_id = (SELECT user_id FROM cars WHERE id = ?1)
		  AND m.car_id = ?1 AND m.revoked_at IS NULL
		ORDER BY 1`, s.scope.CarID)
	if err != nil {
		return domain.FamilySettlement{}, err
	}
	for rows.Next() {
		var p domain.SettlementParticipant
		if err := rows.Scan(&p.ActorID, &p.DisplayName); err != nil {
			rows.Close()
			return domain.FamilySettlement{}, err
		}
		if p.ActorID > 0 && !seen[p.ActorID] {
			seen[p.ActorID] = true
			participants = append(participants, p)
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return domain.FamilySettlement{}, err
	}
	rows.Close()

	expenses := make([]domain.FamilySettlementExpense, 0)
	rows, err = s.DB.QueryContext(ctx, `
		SELECT COALESCE(e.created_by_user_id, c.user_id), e.entry_date, e.amount_kopecks,
		       CASE WHEN e.refund_of_expense_id IS NULL THEN 0 ELSE 1 END
		FROM expenses e JOIN cars c ON c.id = e.car_id
		WHERE e.car_id = ? AND e.entry_date BETWEEN ? AND ?
		ORDER BY e.entry_date, e.id`, s.scope.CarID, from, to)
	if err != nil {
		return domain.FamilySettlement{}, err
	}
	for rows.Next() {
		var expense domain.FamilySettlementExpense
		var refund int
		if err := rows.Scan(&expense.ActorID, &expense.Date, &expense.AmountKopecks, &refund); err != nil {
			rows.Close()
			return domain.FamilySettlement{}, err
		}
		expense.IsRefund = refund != 0
		expenses = append(expenses, expense)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return domain.FamilySettlement{}, err
	}
	rows.Close()

	// Include custom-share owners and expense authors in the participant list
	// so totals and configured basis points always reconcile.
	extra := make([]domain.UserID, 0)
	for id := range budget.CustomShares {
		if id > 0 && !seen[id] {
			seen[id] = true
			extra = append(extra, id)
		}
	}
	for _, expense := range expenses {
		if expense.ActorID > 0 && !seen[expense.ActorID] {
			seen[expense.ActorID] = true
			extra = append(extra, expense.ActorID)
		}
	}
	sort.Slice(extra, func(i, j int) bool { return extra[i] < extra[j] })
	for _, id := range extra {
		var name string
		err := s.DB.QueryRowContext(ctx, `SELECT display_name FROM users WHERE id = ?`, id).Scan(&name)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return domain.FamilySettlement{}, err
		}
		participants = append(participants, domain.SettlementParticipant{ActorID: id, DisplayName: name})
	}

	return domain.BuildFamilySettlement(domain.FamilySettlementInput{
		From: from, To: to, Currency: budget.Currency,
		MonthlyLimitMinor: budget.MonthlyLimitMinor, SplitMode: budget.SplitMode,
		CustomShares: budget.CustomShares, Participants: participants, Expenses: expenses,
	})
}
