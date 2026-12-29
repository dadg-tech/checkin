package store

import (
	"context"
	"database/sql"

	"checkin/server/internal/domain"
)

func queryForecast(ctx context.Context, tx *sql.Tx, carID domain.CarID, today string) (domain.Forecast, error) {
	var car domain.Car
	err := tx.QueryRowContext(ctx, "SELECT odometer_km, odometer_updated_at FROM cars WHERE id = ?", carID).
		Scan(&car.OdometerKm, &car.OdometerUpdatedAt)
	if err != nil {
		return domain.Forecast{}, err
	}
	pace, err := maintenanceMileageForecast(ctx, tx, carID, car, today)
	if err != nil {
		return domain.Forecast{}, err
	}
	rows, err := tx.QueryContext(ctx, `
		SELECT id, title, due_date, due_odometer_km, interval_months, interval_km,
			expected_amount_kopecks, `+maintenanceLastAmount+`
		FROM maintenance_items WHERE car_id = ?`, carID)
	if err != nil {
		return domain.Forecast{}, err
	}
	defer rows.Close()
	var items []domain.MaintenanceItem
	for rows.Next() {
		var item domain.MaintenanceItem
		if err := rows.Scan(&item.ID, &item.Title, &item.DueDate, &item.DueOdometerKm, &item.IntervalMonths, &item.IntervalKm,
			&item.ExpectedAmountKopecks, &item.LastAmountKopecks); err != nil {
			return domain.Forecast{}, err
		}
		items = append(items, domain.EvaluateMaintenance(item, car.OdometerKm, today))
	}
	if err := rows.Err(); err != nil {
		return domain.Forecast{}, err
	}
	domain.SortMaintenance(items)
	obligations, err := queryEstimatedObligations(ctx, tx, carID, today, items, false)
	if err != nil {
		return domain.Forecast{}, err
	}
	return domain.BuildForecast(items, pace, today, obligations...), nil
}
