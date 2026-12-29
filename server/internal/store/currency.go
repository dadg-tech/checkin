package store

import (
	"context"
	"database/sql"
	"encoding/json"

	"checkin/server/internal/domain"
)

func (s *ExpenseRepo) Currency(ctx context.Context) (string, error) {
	return s.currency(ctx, s.DB)
}

func (s *carCore) currency(ctx context.Context, db rowQuerier) (string, error) {
	var code string
	err := db.QueryRowContext(ctx, "SELECT currency FROM cars WHERE id = ? AND user_id = ?", s.scope.CarID, s.scope.UserID).Scan(&code)
	return code, err
}

func (s *carCore) checkCurrency(ctx context.Context, tx *sql.Tx, code string) error {
	base, err := s.currency(ctx, tx)
	if err != nil {
		return err
	}
	if domain.LedgerCurrency(code) != base {
		return &domain.ValidationError{Field: "ledgerCurrency", Message: "Валюта операции не совпадает с валютой автомобиля."}
	}
	return nil
}

func chooseLedgerCurrency(ctx context.Context, tx *sql.Tx, id domain.CarID, code string) error {
	// A pending placeholder may already contain records from other clients.
	result, err := tx.ExecContext(ctx, `UPDATE cars SET currency=?2 WHERE id=?1 AND currency='RUB' AND ownership_purchase_price_kopecks IS NULL
 AND NOT EXISTS (SELECT 1 FROM expenses WHERE car_id=?1)
 AND NOT EXISTS (SELECT 1 FROM trips WHERE car_id=?1)
 AND NOT EXISTS (SELECT 1 FROM csv_imports WHERE car_id=?1)
 AND NOT EXISTS (SELECT 1 FROM mcp_imports WHERE car_id=?1)
 AND NOT EXISTS (SELECT 1 FROM missed_fuel_reminders WHERE car_id=?1)
 AND NOT EXISTS (SELECT 1 FROM car_inbound_emails WHERE car_id=?1)
 AND NOT EXISTS (SELECT 1 FROM inbound_email_drafts WHERE car_id=?1)
 AND NOT EXISTS (SELECT 1 FROM bmw_club_consent WHERE car_id=?1)
 AND NOT EXISTS (SELECT 1 FROM service_logs WHERE car_id=?1)
 AND NOT EXISTS (SELECT 1 FROM maintenance_items WHERE car_id=?1)
 AND NOT EXISTS (SELECT 1 FROM expense_templates WHERE car_id=?1)
 AND NOT EXISTS (SELECT 1 FROM car_passport_items WHERE car_id=?1)
 AND NOT EXISTS (SELECT 1 FROM insurance_policies WHERE car_id=?1)
 AND NOT EXISTS (SELECT 1 FROM bank_imports WHERE car_id=?1)
 AND NOT EXISTS (SELECT 1 FROM agreed_estimates WHERE car_id=?1)
 AND NOT EXISTS (SELECT 1 FROM parking_sessions WHERE car_id=?1)
 AND NOT EXISTS (SELECT 1 FROM part_candidates WHERE car_id=?1)
 AND NOT EXISTS (SELECT 1 FROM part_price_quotes WHERE car_id=?1)
 AND NOT EXISTS (SELECT 1 FROM part_cross_refs WHERE car_id=?1)
 AND NOT EXISTS (SELECT 1 FROM workshop_handoffs WHERE car_id=?1)
 AND NOT EXISTS (SELECT 1 FROM installed_parts WHERE car_id=?1)
 AND NOT EXISTS (SELECT 1 FROM supplies WHERE car_id=?1)
 AND NOT EXISTS (SELECT 1 FROM retrofit_projects WHERE car_id=?1)
 AND NOT EXISTS (SELECT 1 FROM car_valuations WHERE car_id=?1)
 AND NOT EXISTS (SELECT 1 FROM car_financing WHERE car_id=?1)
 AND NOT EXISTS (SELECT 1 FROM car_family_budgets WHERE car_id=?1)
 AND NOT EXISTS (SELECT 1 FROM fuel_checkout_orders WHERE car_id=?1)`, id, code)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err == nil && n == 0 {
		return &domain.ValidationError{Field: "currency", Message: "Нельзя изменить валюту машины с существующими записями."}
	}
	return err
}

func encodeExchange(x *domain.ExpenseExchange) any {
	if x == nil {
		return nil
	}
	data, _ := json.Marshal(x)
	return string(data)
}
