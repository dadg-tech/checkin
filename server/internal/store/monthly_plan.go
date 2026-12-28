package store

import (
	"context"
	"database/sql"

	"checkin/server/internal/domain"
)

func queryMonthlyPlan(ctx context.Context, tx *sql.Tx, carID domain.CarID, today string) (domain.MonthlyPlan, error) {
	var car domain.Car
	err := tx.QueryRowContext(ctx, "SELECT odometer_km, odometer_updated_at FROM cars WHERE id = ?", carID).
		Scan(&car.OdometerKm, &car.OdometerUpdatedAt)
	if err != nil {
		return domain.MonthlyPlan{}, err
	}
	pace, err := maintenanceMileageForecast(ctx, tx, carID, car, today)
	if err != nil {
		return domain.MonthlyPlan{}, err
	}
	rows, err := tx.QueryContext(ctx, `
		SELECT id, kind, title, due_date, due_odometer_km,
			expected_amount_kopecks, `+maintenanceLastAmount+`
		FROM maintenance_items WHERE car_id = ?`, carID)
	if err != nil {
		return domain.MonthlyPlan{}, err
	}
	defer rows.Close()
	var items []domain.MaintenanceItem
	for rows.Next() {
		var item domain.MaintenanceItem
		if err := rows.Scan(&item.ID, &item.Kind, &item.Title, &item.DueDate, &item.DueOdometerKm,
			&item.ExpectedAmountKopecks, &item.LastAmountKopecks); err != nil {
			return domain.MonthlyPlan{}, err
		}
		item = domain.EvaluateMaintenance(item, car.OdometerKm, today)
		item.EstimatedDueDate = pace.Estimate(item)
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return domain.MonthlyPlan{}, err
	}
	policies, err := queryInsurancePolicies(ctx, tx, carID)
	if err != nil {
		return domain.MonthlyPlan{}, err
	}
	tires, err := queryTires(ctx, tx, carID)
	if err != nil {
		return domain.MonthlyPlan{}, err
	}
	obligations, err := queryEstimatedObligations(ctx, tx, carID, today, items, true)
	if err != nil {
		return domain.MonthlyPlan{}, err
	}
	return domain.BuildMonthlyPlan(today, items, policies, tires, obligations...), nil
}

func queryTires(ctx context.Context, tx *sql.Tx, carID domain.CarID) (domain.Tires, error) {
	tires := domain.Tires{Sets: []domain.TireSet{}}
	sets, err := queryItems(ctx, tx, func(row scanner) (domain.TireSet, error) {
		var set domain.TireSet
		err := row.Scan(&set.Season, &set.Model, &set.Size, &set.PurchaseDate, &set.StorageLocation,
			&set.PurchaseExpenseID, &set.LifespanKm)
		return set, err
	}, `
		SELECT season, model, size, purchase_date, storage_location, purchase_expense_id, lifespan_km
		FROM tire_sets WHERE car_id = ? ORDER BY season`, carID)
	if err != nil {
		return domain.Tires{}, err
	}
	if sets != nil {
		tires.Sets = sets
	}
	tires.Changeovers, err = queryItems(ctx, tx, scanChangeover, `
		SELECT id, season, date, odometer_km FROM tire_changeovers
		WHERE car_id = ? ORDER BY date DESC, odometer_km DESC`, carID)
	if err != nil {
		return domain.Tires{}, err
	}
	return tires, nil
}
