package store

import (
	"context"
	"database/sql"
	"slices"

	"checkin/server/internal/domain"
)

type PriceBreakdown struct {
	Operation        string `json:"operation"`
	LaborKopecks     int64  `json:"laborKopecks"`
	MaterialsKopecks int64  `json:"materialsKopecks"`
	Share            bool   `json:"share"`
}

func (s *MaintenanceRepo) checkOrderPrices(ctx context.Context, tx *sql.Tx, input WorkOrderInput, recorded map[int64]domain.ServiceLog) error {
	shared := make(map[string]bool)
	priced := false
	for _, line := range input.Works {
		p := line.PriceBreakdown
		if p == nil {
			continue
		}
		priced = true
		if domain.OperationTitle(p.Operation) == "" {
			return &domain.ValidationError{Field: "priceBreakdown", Message: "Выберите операцию из справочника."}
		}
		if p.Operation == "front_discs" || p.Operation == "rear_discs" {
			if domain.IncludesBrakePads(line.Title) || slices.ContainsFunc(line.Parts, func(part PartInput) bool {
				return domain.IncludesBrakePads(part.Name)
			}) {
				return &domain.ValidationError{Field: "priceBreakdown", Message: "Отделите колодки от замены дисков или уберите разбивку."}
			}
		}
		// Never infer a split from the whole payment, even on a single-job visit.
		amount := line.Amount
		if line.ServiceLogID != nil {
			log := recorded[*line.ServiceLogID]
			if log.DoneDate != input.PaidDate {
				return &domain.ValidationError{Field: "priceBreakdown", Message: "Дата работы и платежа различается. Уберите разбивку цены."}
			}
			amount = log.Amount
		}
		if amount == nil || p.LaborKopecks <= 0 || p.MaterialsKopecks < 0 ||
			p.LaborKopecks > int64(*amount) || p.MaterialsKopecks != int64(*amount)-p.LaborKopecks {
			return &domain.ValidationError{Field: "priceBreakdown", Message: "Укажите цену работы. Вместе с материалами она должна совпадать с суммой строки."}
		}
		if p.Share {
			if !s.clubOwner(ctx) {
				return ErrCarForbidden
			}
			if shared[p.Operation] {
				return &domain.ValidationError{Field: "priceBreakdown", Message: "Для BMW Club выберите одну строку по каждой операции."}
			}
			shared[p.Operation] = true
		}
	}
	// The original Telegram batch can carry pre-discount or incomplete prices.
	// Keep unpriced supplements working, but reject unbalanced price submissions.
	if priced {
		remaining := input.PaidKopecks
		for _, log := range recorded {
			if log.Amount != nil {
				if *log.Amount > remaining {
					return &domain.ValidationError{Field: "priceBreakdown", Message: "Сумма записанных работ превышает платёж. Уберите разбивку цены."}
				}
				remaining -= *log.Amount
			}
		}
	}
	if len(shared) > 0 {
		var enrolled bool
		err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM bmw_club_consent WHERE car_id = ?)", s.scope.CarID).Scan(&enrolled)
		if err != nil {
			return err
		}
		if !enrolled {
			return &domain.ValidationError{Field: "priceBreakdown", Message: "Подтвердите участие в BMW Club или снимите отметку о передаче цены."}
		}
	}
	return nil
}

func (s *MaintenanceRepo) saveOrderPrice(ctx context.Context, tx *sql.Tx, logID int64, price PriceBreakdown) error {
	var sharedCarID *domain.CarID
	if price.Share {
		sharedCarID = &s.scope.CarID
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO work_order_prices (car_id, service_log_id, operation, labor_kopecks, materials_kopecks, shared_car_id)
		VALUES (?, ?, ?, ?, ?, ?)`, s.scope.CarID, logID, price.Operation, price.LaborKopecks, price.MaterialsKopecks, sharedCarID)
	return err
}

func (s *MaintenanceRepo) readOrderPrices(ctx context.Context, db rowsQuerier, result *WorkOrderResult) error {
	rows, err := db.QueryContext(ctx, `
		SELECT p.service_log_id, p.operation, p.labor_kopecks, p.materials_kopecks, p.shared_car_id IS NOT NULL
		FROM service_log_payments l JOIN work_order_prices p USING (car_id, service_log_id)
		WHERE l.car_id = ? AND l.expense_id = ?`, s.scope.CarID, result.ExpenseID)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var price PriceBreakdown
		if err := rows.Scan(&id, &price.Operation, &price.LaborKopecks, &price.MaterialsKopecks, &price.Share); err != nil {
			return err
		}
		if result.PriceBreakdowns == nil {
			result.PriceBreakdowns = make(map[int64]PriceBreakdown)
		}
		price.Share = price.Share && s.clubOwner(ctx)
		result.PriceBreakdowns[id] = price
	}
	return rows.Err()
}
