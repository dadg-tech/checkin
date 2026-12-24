package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"time"

	"checkin/server/internal/market"
)

type MarketWatch struct {
	Model     market.Model   `json:"model"`
	Year      int            `json:"year"`
	Months    []market.Point `json:"months"`
	UpdatedAt time.Time      `json:"updatedAt"`
}

func (s *ExpenseRepo) MarketWatch(ctx context.Context) (*MarketWatch, error) {
	var watch MarketWatch
	var months []byte
	var updated int64
	err := s.DB.QueryRowContext(ctx, `
        SELECT model_id, make, model_name, year, months, updated_at_ns
        FROM car_market_watches WHERE car_id = ?`, s.scope.CarID).
		Scan(&watch.Model.ID, &watch.Model.Make, &watch.Model.Name, &watch.Year, &months, &updated)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if err = json.Unmarshal(months, &watch.Months); err != nil {
		return nil, err
	}
	watch.UpdatedAt = time.Unix(0, updated).UTC()
	return &watch, nil
}

func (s *ExpenseRepo) SaveMarketWatch(ctx context.Context, watch MarketWatch) error {
	months, err := json.Marshal(watch.Months)
	if err != nil {
		return err
	}
	_, err = s.DB.ExecContext(ctx, `
        INSERT INTO car_market_watches (car_id,model_id,make,model_name,year,months,updated_at_ns)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(car_id) DO UPDATE SET
            model_id=excluded.model_id, make=excluded.make, model_name=excluded.model_name,
            year=excluded.year, months=excluded.months, updated_at_ns=excluded.updated_at_ns`,
		s.scope.CarID, watch.Model.ID, watch.Model.Make, watch.Model.Name, watch.Year, string(months), watch.UpdatedAt.UnixNano())
	return err
}

func (s *ExpenseRepo) RefreshMarketWatch(ctx context.Context, previous MarketWatch, points []market.Point) error {
	months, err := json.Marshal(points)
	if err != nil {
		return err
	}
	_, err = s.DB.ExecContext(ctx, `
        UPDATE car_market_watches SET months = ?, updated_at_ns = ?
        WHERE car_id = ? AND model_id = ? AND year = ? AND updated_at_ns = ?`,
		string(months), time.Now().UnixNano(), s.scope.CarID, previous.Model.ID, previous.Year, previous.UpdatedAt.UnixNano())
	return err
}

func (s *ExpenseRepo) DeleteMarketWatch(ctx context.Context) error {
	_, err := s.DB.ExecContext(ctx, "DELETE FROM car_market_watches WHERE car_id = ?", s.scope.CarID)
	return err
}
