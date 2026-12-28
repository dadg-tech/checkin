package store

import (
	"context"
	"database/sql"
	"errors"

	"checkin/server/internal/domain"
)

const partQuoteColumns = `id, part_plan_id, oem_number, brand, part_number, kind, seller,
	price_kopecks, currency, url, quoted_on, created_at`

const partCrossRefColumns = `id, oem_number, analog_brand, analog_number, note, created_at`

func scanPartQuote(row scanner) (domain.PartPriceQuote, error) {
	var quote domain.PartPriceQuote
	var planID sql.NullString
	err := row.Scan(&quote.ID, &planID, &quote.OEMNumber, &quote.Brand, &quote.PartNumber, &quote.Kind,
		&quote.Seller, &quote.PriceKopecks, &quote.Currency, &quote.URL, &quote.QuotedOn, &quote.CreatedAt)
	if planID.Valid {
		value := planID.String
		quote.PartPlanID = &value
	}
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return quote, err
}

func scanPartCrossRef(row scanner) (domain.PartCrossRef, error) {
	var ref domain.PartCrossRef
	err := row.Scan(&ref.ID, &ref.OEMNumber, &ref.AnalogBrand, &ref.AnalogNumber, &ref.Note, &ref.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return ref, err
}

func (s *MaintenanceRepo) PartQuotes(ctx context.Context) ([]domain.PartPriceQuote, error) {
	return queryItems(ctx, s.DB, scanPartQuote, `
		SELECT `+partQuoteColumns+`
		FROM part_price_quotes WHERE car_id = ?
		ORDER BY quoted_on DESC, id DESC`, s.scope.CarID)
}

func (s *MaintenanceRepo) CreatePartQuote(ctx context.Context, input domain.PartQuoteInput) (domain.PartPriceQuote, error) {
	if err := s.requireOwner(ctx); err != nil {
		return domain.PartPriceQuote{}, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.PartPriceQuote{}, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.PartPriceQuote{}, err
	}
	if err := input.Normalize(domain.Today()); err != nil {
		return domain.PartPriceQuote{}, err
	}
	currency, err := s.currency(ctx, tx)
	if err != nil {
		return domain.PartPriceQuote{}, err
	}
	if input.Currency == "" {
		input.Currency = domain.LedgerCurrency(currency)
	}
	if input.Currency != domain.LedgerCurrency(currency) {
		return domain.PartPriceQuote{}, &domain.ValidationError{Field: "currency", Message: "Валюта котировки должна совпадать с валютой автомобиля."}
	}
	if input.PartPlanID != nil {
		var exists bool
		if err := tx.QueryRowContext(ctx, `
			SELECT EXISTS (SELECT 1 FROM part_candidates WHERE car_id = ? AND id = ?)`,
			s.scope.CarID, *input.PartPlanID).Scan(&exists); err != nil {
			return domain.PartPriceQuote{}, err
		}
		if !exists {
			return domain.PartPriceQuote{}, &domain.ValidationError{Field: "partPlanId", Message: "Деталь не найдена в плане закупок этого автомобиля."}
		}
	}
	quote := domain.PartPriceQuote{
		PartPlanID: input.PartPlanID, OEMNumber: input.OEMNumber, Brand: input.Brand,
		PartNumber: input.PartNumber, Kind: input.Kind, Seller: input.Seller,
		PriceKopecks: input.PriceKopecks, Currency: input.Currency, URL: input.URL,
		QuotedOn: input.QuotedOn, CreatedAt: domain.Timestamp(),
	}
	err = tx.QueryRowContext(ctx, `
		INSERT INTO part_price_quotes (
			car_id, part_plan_id, oem_number, brand, part_number, kind, seller,
			price_kopecks, currency, url, quoted_on, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
		s.scope.CarID, quote.PartPlanID, quote.OEMNumber, quote.Brand, quote.PartNumber,
		quote.Kind, quote.Seller, quote.PriceKopecks, quote.Currency, quote.URL,
		quote.QuotedOn, quote.CreatedAt).Scan(&quote.ID)
	if err != nil {
		return domain.PartPriceQuote{}, err
	}
	return quote, tx.Commit()
}

func (s *MaintenanceRepo) DeletePartQuote(ctx context.Context, id int64) error {
	return s.deleteOwnedPartRow(ctx, "part_price_quotes", id)
}

func (s *MaintenanceRepo) PartCrossRefs(ctx context.Context) ([]domain.PartCrossRef, error) {
	return queryItems(ctx, s.DB, scanPartCrossRef, `
		SELECT `+partCrossRefColumns+`
		FROM part_cross_refs WHERE car_id = ?
		ORDER BY oem_number, analog_brand, analog_number, id`, s.scope.CarID)
}

func (s *MaintenanceRepo) CreatePartCrossRef(ctx context.Context, input domain.PartCrossRefInput) (domain.PartCrossRef, error) {
	if err := s.requireOwner(ctx); err != nil {
		return domain.PartCrossRef{}, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.PartCrossRef{}, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.PartCrossRef{}, err
	}
	if err := input.Normalize(); err != nil {
		return domain.PartCrossRef{}, err
	}
	ref := domain.PartCrossRef{
		OEMNumber: input.OEMNumber, AnalogBrand: input.AnalogBrand,
		AnalogNumber: input.AnalogNumber, Note: input.Note, CreatedAt: domain.Timestamp(),
	}
	err = tx.QueryRowContext(ctx, `
		INSERT INTO part_cross_refs (car_id, oem_number, analog_brand, analog_number, note, created_at)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT (car_id, oem_number, analog_brand, analog_number) DO NOTHING
		RETURNING id`,
		s.scope.CarID, ref.OEMNumber, ref.AnalogBrand, ref.AnalogNumber, ref.Note, ref.CreatedAt).Scan(&ref.ID)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.PartCrossRef{}, &domain.ValidationError{Field: "analogNumber", Message: "Такая кросс-ссылка уже есть для этого OEM-номера."}
	}
	if err != nil {
		return domain.PartCrossRef{}, err
	}
	return ref, tx.Commit()
}

func (s *MaintenanceRepo) DeletePartCrossRef(ctx context.Context, id int64) error {
	return s.deleteOwnedPartRow(ctx, "part_cross_refs", id)
}

func (s *MaintenanceRepo) deleteOwnedPartRow(ctx context.Context, table string, id int64) error {
	if err := s.requireOwner(ctx); err != nil {
		return err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return err
	}
	result, err := tx.ExecContext(ctx, "DELETE FROM "+table+" WHERE car_id = ? AND id = ?", s.scope.CarID, id)
	if err := checkDeleted(result, err); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *MaintenanceRepo) ComparePartQuotes(ctx context.Context, oemNumber string) (domain.PartQuoteComparison, error) {
	oem := domain.NormalizePartNumber(oemNumber)
	if oem == "" {
		return domain.PartQuoteComparison{}, &domain.ValidationError{Field: "oem", Message: "Укажите OEM-номер детали для сравнения."}
	}
	currency, err := s.currency(ctx, s.DB)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return domain.PartQuoteComparison{}, ErrNotFound
		}
		return domain.PartQuoteComparison{}, err
	}
	quotes, err := queryItems(ctx, s.DB, scanPartQuote, `
		SELECT `+partQuoteColumns+`
		FROM part_price_quotes
		WHERE car_id = ? AND oem_number = ? AND currency = ?
		ORDER BY price_kopecks ASC, quoted_on DESC, id DESC`,
		s.scope.CarID, oem, currency)
	if err != nil {
		return domain.PartQuoteComparison{}, err
	}
	return domain.ComparePartQuotes(quotes, oem, currency), nil
}

// ApplyMaintenanceTemplate resolves and inserts template items inside one
// locked per-car transaction so concurrent requests cannot duplicate titles.
func (s *MaintenanceRepo) ApplyMaintenanceTemplate(ctx context.Context, makeName string, severe bool, today string) ([]domain.MaintenanceItem, []string, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, nil, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return nil, nil, err
	}
	rows, err := tx.QueryContext(ctx, "SELECT title FROM maintenance_items WHERE car_id = ?", s.scope.CarID)
	if err != nil {
		return nil, nil, err
	}
	titles := make([]string, 0)
	for rows.Next() {
		var title string
		if err := rows.Scan(&title); err != nil {
			rows.Close()
			return nil, nil, err
		}
		titles = append(titles, title)
	}
	if err := rows.Close(); err != nil {
		return nil, nil, err
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}
	planned, skipped, err := domain.ApplyMaintenanceTemplate(makeName, severe, titles)
	if err != nil {
		return nil, nil, err
	}
	car, err := queryCar(ctx, tx, s.scope.CarID)
	if err != nil {
		return nil, nil, err
	}
	created := make([]domain.MaintenanceItem, 0, len(planned))
	for _, item := range planned {
		if car.OdometerKm <= 0 && item.IntervalKm != nil && item.DueOdometerKm == nil {
			next := *item.IntervalKm
			item.DueOdometerKm = &next
		}
		saved, err := s.createMaintenanceTx(ctx, tx, item, today, nil)
		if err != nil {
			return nil, nil, err
		}
		created = append(created, saved)
	}
	if err := tx.Commit(); err != nil {
		return nil, nil, err
	}
	return created, skipped, nil
}
