package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"

	"checkin/server/internal/domain"
)

const supplyQuery = `SELECT id, name, location, unit, remaining, purchase_date, expense_id
	FROM supply_balances WHERE car_id = ?`

func scanSupply(row scanner) (domain.Supply, error) {
	var item domain.Supply
	err := row.Scan(&item.ID, &item.Name, &item.Location, &item.Unit, &item.Quantity, &item.PurchaseDate, &item.ExpenseID)
	return item, err
}

func (s *MaintenanceRepo) Supplies(ctx context.Context) ([]domain.Supply, error) {
	return queryItems(ctx, s.DB, scanSupply, supplyQuery+" AND remaining > 0 ORDER BY purchase_date DESC, id DESC", s.scope.CarID)
}

func (s *MaintenanceRepo) CreateSupply(ctx context.Context, input domain.CreateSupplyInput, key string) (domain.Supply, bool, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.Supply{}, false, err
	}
	defer tx.Rollback()
	carID := s.scope.CarID
	item, err := scanSupply(tx.QueryRowContext(ctx, supplyQuery+" AND idempotency_key = ?", carID, key))
	if !errors.Is(err, sql.ErrNoRows) {
		return item, false, err
	}

	input.Name = strings.TrimSpace(input.Name)
	if err = input.Validate(); err != nil {
		return domain.Supply{}, false, err
	}
	var expenseID *int64
	if input.Amount != nil {
		expense, err := s.createCarExpense(ctx, tx, domain.Expense{
			Date: input.PurchaseDate, Category: domain.Service, Amount: *input.Amount,
			Comment: input.Name, Source: domain.Manual, IsFullTank: true,
		}, nil)
		if err != nil {
			return domain.Supply{}, false, err
		}
		expenseID = &expense.ID
	}
	item, err = scanSupply(tx.QueryRowContext(ctx, `
		INSERT INTO supplies (car_id, name, location, unit, quantity, purchase_date, expense_id, idempotency_key)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		RETURNING id, name, location, unit, quantity, purchase_date, expense_id`,
		carID, input.Name, input.Location, input.Unit, input.Quantity, input.PurchaseDate, expenseID, key))
	if err != nil {
		return domain.Supply{}, false, err
	}
	err = tx.Commit()
	return item, err == nil, err
}

func (s *MaintenanceRepo) consumeSupplies(ctx context.Context, tx *sql.Tx, log domain.ServiceLog, uses []domain.SupplyUse) (domain.ServiceLog, error) {
	if len(uses) == 0 {
		return log, nil
	}
	if err := s.requireOwner(ctx); err != nil {
		return log, err
	}
	carID := s.scope.CarID
	document := log.Kind == domain.LogDocument
	if !document && log.MaintenanceItemID != nil {
		err := tx.QueryRowContext(ctx, "SELECT kind = ? FROM maintenance_items WHERE car_id = ? AND id = ?",
			domain.MaintenanceDocument, carID, *log.MaintenanceItemID).Scan(&document)
		if err != nil {
			return log, err
		}
	}
	if document {
		return log, &domain.ValidationError{Field: "supplies", Message: "Для документов нельзя списывать расходники."}
	}
	for _, use := range uses {
		result, err := tx.ExecContext(ctx, `
			INSERT INTO supply_uses (car_id, service_log_id, supply_id, quantity)
			SELECT car_id, ?, id, ? FROM supply_balances
			WHERE car_id = ? AND id = ? AND remaining >= ?
			ON CONFLICT (car_id, service_log_id, supply_id) DO NOTHING`,
			log.ID, use.Quantity, carID, use.SupplyID, use.Quantity)
		if err != nil {
			return log, err
		}
		n, err := result.RowsAffected()
		if err != nil {
			return log, err
		}
		if n == 0 {
			return log, &domain.ValidationError{Field: "supplies", Message: "Проверьте остаток и укажите каждую партию только один раз."}
		}
	}
	return scanServiceLogWithCount(tx.QueryRowContext(ctx, "SELECT "+logSelectCols(s.isPG())+
		" FROM service_logs sl WHERE sl.car_id = ? AND sl.id = ?", carID, log.ID))
}
