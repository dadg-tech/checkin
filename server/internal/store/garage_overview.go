package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/market"
)

type GarageOverviewQuery struct {
	Month      string
	RoleFilter domain.GarageRoleFilter
	CohortMode domain.GarageCohortMode
	Now        time.Time
}

type garageCarMeta struct {
	option          domain.CarOption
	spec            string
	odometerKm      int64
	odometerUpdated *string
	lastReadingDate *string
	trackingStart   *string
	trackingEnd     *string
	fullDays        int64
	fullDistanceKm  *int64
	marketWatch     *MarketWatch
}

func (s *GarageRepo) GarageOverview(ctx context.Context, userID domain.UserID, q GarageOverviewQuery) (domain.GarageOverview, error) {
	if q.Now.IsZero() {
		q.Now = time.Now()
	}
	today := q.Now.Format(time.DateOnly)
	currentMonth := today[:7]
	if q.Month == "" {
		q.Month = currentMonth
	}
	monthStart, err := domain.ParseMonth(q.Month)
	if err != nil {
		return domain.GarageOverview{}, err
	}
	if q.RoleFilter == "" {
		q.RoleFilter = domain.GarageRoleAll
	}
	if !q.RoleFilter.Valid() {
		return domain.GarageOverview{}, &domain.ValidationError{Field: "role", Message: "Укажите фильтр доступа: all, owner или editor."}
	}
	if q.CohortMode == "" {
		q.CohortMode = domain.GarageCohortAll
	}
	if !q.CohortMode.Valid() {
		return domain.GarageOverview{}, &domain.ValidationError{Field: "cohort", Message: "Укажите режим сравнения: all, equal_days, equal_km или month."}
	}

	allCars, err := s.Cars(ctx, userID)
	if err != nil {
		return domain.GarageOverview{}, err
	}

	filtered := make([]domain.CarOption, 0, len(allCars))
	for _, c := range allCars {
		if q.RoleFilter.Matches(c.AccessRole) {
			filtered = append(filtered, c)
		}
	}

	readDB := s.DB
	if s.summaryReaders != nil {
		readDB = s.summaryReaders
	}
	tx, err := readDB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return domain.GarageOverview{}, err
	}
	defer tx.Rollback()

	horizonUntil := domain.AddCalendarDays(domain.AddCalendarMonths(today, 3), -1)
	monthDates := monthSummaryDates(monthStart)
	monthBaseline := monthSummaryDates(monthStart.AddDate(0, -1, 0))

	metas := make([]garageCarMeta, 0, len(filtered))
	currenciesByCarID := make(map[domain.CarID]string, len(filtered))
	activeCurrencies := make(map[string]struct{})
	comparisonCurrencies := make(map[string]struct{})
	for _, opt := range filtered {
		meta, err := loadGarageCarMeta(ctx, tx, opt, today)
		if err != nil {
			return domain.GarageOverview{}, err
		}
		metas = append(metas, meta)
		currency := meta.option.Currency
		currenciesByCarID[opt.ID] = currency
		comparisonCurrencies[currency] = struct{}{}
		if opt.ArchivedAt == nil {
			activeCurrencies[currency] = struct{}{}
		}
	}

	overview := domain.GarageOverview{
		CurrenciesByCarID: currenciesByCarID,
		AsOf:              today,
		Month:             q.Month,
		RoleFilter:        q.RoleFilter,
		Portfolio: domain.GaragePortfolioRollup{
			Month:            q.Month,
			CashTotalKopecks: new(big.Int),
			Accrual: &domain.GaragePortfolioAccrual{
				FuelWashKopecks:        new(big.Int),
				OtherKopecks:           new(big.Int),
				ServiceKopecks:         new(big.Int),
				InsuranceKopecks:       new(big.Int),
				TiresKopecks:           new(big.Int),
				TotalKopecks:           new(big.Int),
				TotalWithMarketKopecks: new(big.Int),
			},
			SinkingFund: &domain.GaragePortfolioSinkingFund{
				AsOf:                  today,
				Until:                 horizonUntil,
				Maintenance3mKopecks:  new(big.Int),
				Insurance3mKopecks:    new(big.Int),
				Total3mKopecks:        new(big.Int),
				MonthlyReserveKopecks: new(big.Int),
				IncompleteCarIDs:      []domain.CarID{},
			},
			Cars: make([]domain.GaragePortfolioCarRollup, 0, len(filtered)),
		},
		Calendar: domain.GarageUnifiedCalendar{
			AsOf:       today,
			Until:      horizonUntil,
			Events:     make([]domain.GarageCalendarEvent, 0),
			Incomplete: make([]domain.GarageCalendarIncompleteItem, 0),
		},
		Comparison: domain.GarageTcoComparison{
			CohortMode: q.CohortMode,
			Cars:       make([]domain.GarageCarTcoBenchmark, 0, len(filtered)),
		},
	}

	if len(activeCurrencies) > 1 {
		overview.Portfolio.CashTotalKopecks = nil
		overview.Portfolio.Accrual = nil
		overview.Portfolio.SinkingFund = nil
	}
	accrual := overview.Portfolio.Accrual
	sinkingFund := overview.Portfolio.SinkingFund
	for _, meta := range metas {
		opt := meta.option

		overview.Portfolio.Coverage.TotalAccessibleCars++
		if opt.ArchivedAt != nil {
			overview.Portfolio.Coverage.ArchivedCars++
			overview.Portfolio.Coverage.ExcludedArchivedCars++
			continue
		}
		overview.Portfolio.Coverage.ActiveCars++
		overview.Portfolio.Coverage.SinkingFundIncludedCars++

		// 1. Monthly Portfolio Roll-up (active cars only)
		monthDays := trackingDays(monthDates, meta.trackingStart, today)
		cashSummary, err := queryExpenseSummary(ctx, tx, opt.ID, monthDates, today, monthDays)
		if err != nil {
			return domain.GarageOverview{}, err
		}
		if overview.Portfolio.CashTotalKopecks != nil {
			overview.Portfolio.CashTotalKopecks.Add(overview.Portfolio.CashTotalKopecks, cashSummary.TotalKopecks)
		}
		overview.Portfolio.Coverage.CashIncludedCars++

		var carAccrualTotal *big.Int
		var carMarketDelta *big.Int
		if monthDays > 0 && meta.trackingStart != nil {
			tracked := summaryDates{max(monthDates.first, *meta.trackingStart), min(monthDates.last, today)}
			dist, err := queryDistance(ctx, tx, opt.ID, tracked, monthBaseline)
			if err != nil {
				return domain.GarageOverview{}, err
			}
			oc, err := queryOwnershipCost(ctx, tx, s.IsPostgres(), opt.ID, tracked, monthDays, dist)
			if err != nil {
				return domain.GarageOverview{}, err
			}
			if oc != nil {
				overview.Portfolio.Coverage.AccrualIncludedCars++
				if accrual != nil {
					accrual.FuelWashKopecks.Add(accrual.FuelWashKopecks, oc.FuelWashKopecks)
					accrual.OtherKopecks.Add(accrual.OtherKopecks, oc.OtherKopecks)
					if oc.ParkingKopecks != nil {
						accrual.OtherKopecks.Add(accrual.OtherKopecks, oc.ParkingKopecks)
					}
					accrual.ServiceKopecks.Add(accrual.ServiceKopecks, oc.ServiceKopecks)
					accrual.InsuranceKopecks.Add(accrual.InsuranceKopecks, oc.InsuranceKopecks)
					accrual.TiresKopecks.Add(accrual.TiresKopecks, oc.TiresKopecks)
				}

				carAccrualTotal = new(big.Int).Add(oc.FuelWashKopecks, oc.OtherKopecks)
				if oc.ParkingKopecks != nil {
					carAccrualTotal.Add(carAccrualTotal, oc.ParkingKopecks)
				}
				carAccrualTotal.Add(carAccrualTotal, oc.ServiceKopecks)
				carAccrualTotal.Add(carAccrualTotal, oc.InsuranceKopecks)
				carAccrualTotal.Add(carAccrualTotal, oc.TiresKopecks)
				if accrual != nil {
					accrual.TotalKopecks.Add(accrual.TotalKopecks, carAccrualTotal)
				}

				if mc := marketChangeForWatch(oc, meta.marketWatch, q.Now, currentMonth, false); mc != nil && mc.AmountKopecks != nil {
					carMarketDelta = new(big.Int).Set(mc.AmountKopecks)
					if accrual != nil {
						if accrual.MarketKopecks == nil {
							accrual.MarketKopecks = new(big.Int)
						}
						accrual.MarketKopecks.Add(accrual.MarketKopecks, carMarketDelta)
					}
					overview.Portfolio.Coverage.MarketIncludedCars++
				}
			}
		}

		// 2. Unified Dual-Trigger Calendar + Sinking Fund (active cars only)
		forecast, pace, err := queryForecastWithPace(ctx, tx, opt.ID, meta.odometerKm, meta.odometerUpdated, today)
		if err != nil {
			return domain.GarageOverview{}, err
		}

		staleOdo, staleDetail := domain.IsOdometerStale(meta.odometerKm, meta.lastReadingDate, today)
		if staleOdo {
			overview.Portfolio.Coverage.MissingOdometerCars++
			overview.Calendar.Incomplete = append(overview.Calendar.Incomplete, domain.GarageCalendarIncompleteItem{
				CarID:      opt.ID,
				CarName:    opt.Name,
				AccessRole: opt.AccessRole,
				Kind:       domain.IncompleteStaleOdometer,
				Title:      "Устаревший или отсутствующий одометр",
				Detail:     staleDetail,
			})
		}

		for _, entry := range forecast.Entries {
			trigger := domain.CalendarTriggerDate
			switch entry.Reason {
			case "overdue":
				trigger = domain.CalendarTriggerOverdue
			case "mileage":
				trigger = domain.CalendarTriggerMileage
			}
			daysLeft := domain.CalendarDaysBetween(today, entry.Date)
			overview.Calendar.Events = append(overview.Calendar.Events, domain.GarageCalendarEvent{
				ID:            fmt.Sprintf("maint:%d:%d:%s", opt.ID, entry.ItemID, entry.Date),
				CarID:         opt.ID,
				CarName:       opt.Name,
				AccessRole:    opt.AccessRole,
				Source:        domain.CalendarSourceMaintenance,
				Trigger:       trigger,
				Date:          entry.Date,
				Title:         entry.Title,
				AmountKopecks: entry.AmountKopecks,
				AmountSource:  entry.Source,
				DaysRemaining: &daysLeft,
			})
		}
		for _, title := range forecast.Unscheduled {
			overview.Calendar.Incomplete = append(overview.Calendar.Incomplete, domain.GarageCalendarIncompleteItem{
				CarID:      opt.ID,
				CarName:    opt.Name,
				AccessRole: opt.AccessRole,
				Kind:       domain.IncompleteUnscheduled,
				Title:      title,
				Detail:     "ТО задано только по пробегу, но темп пробега не определён.",
			})
		}
		for _, title := range forecast.MissingTarget {
			overview.Calendar.Incomplete = append(overview.Calendar.Incomplete, domain.GarageCalendarIncompleteItem{
				CarID:      opt.ID,
				CarName:    opt.Name,
				AccessRole: opt.AccessRole,
				Kind:       domain.IncompleteMissingTarget,
				Title:      title,
				Detail:     "В плане ТО не указана следующая дата или целевой пробег.",
			})
		}
		for _, title := range forecast.CalendarOnly {
			overview.Calendar.Incomplete = append(overview.Calendar.Incomplete, domain.GarageCalendarIncompleteItem{
				CarID:      opt.ID,
				CarName:    opt.Name,
				AccessRole: opt.AccessRole,
				Kind:       domain.IncompleteCalendarOnly,
				Title:      title,
				Detail:     "Учтена только календарная дата: нет темпа пробега для пробегового триггера.",
			})
		}

		// Tires (seasonal changeover + lifespan wear)
		currentSeason, tireUsages, err := queryTireUsageForCalendar(ctx, tx, s.IsPostgres(), opt.ID, today)
		if err != nil {
			return domain.GarageOverview{}, err
		}
		tireEvents, tireIncomplete := domain.BuildUnifiedTireEvents(opt.ID, opt.Name, opt.AccessRole, currentSeason, tireUsages, pace, today, horizonUntil)
		overview.Calendar.Events = append(overview.Calendar.Events, tireEvents...)
		overview.Calendar.Incomplete = append(overview.Calendar.Incomplete, tireIncomplete...)

		// Insurance policies (expiring / recently expired)
		policies, err := queryInsurancePolicies(ctx, tx, opt.ID)
		if err != nil {
			return domain.GarageOverview{}, err
		}
		insEvents, ins3m, insUnknown := domain.BuildUnifiedInsuranceEvents(opt.ID, opt.Name, opt.AccessRole, policies, today, horizonUntil)
		overview.Calendar.Events = append(overview.Calendar.Events, insEvents...)

		// Sinking Fund aggregation (active cars only)
		carSinking3m := new(big.Int).Add(forecast.TotalKopecks, ins3m)
		carSinkingMonthly := new(big.Int).Add(carSinking3m, big.NewInt(2))
		carSinkingMonthly.Quo(carSinkingMonthly, big.NewInt(3))

		if sinkingFund != nil {
			sinkingFund.Maintenance3mKopecks.Add(sinkingFund.Maintenance3mKopecks, forecast.TotalKopecks)
			sinkingFund.Insurance3mKopecks.Add(sinkingFund.Insurance3mKopecks, ins3m)
			sinkingFund.Total3mKopecks.Add(sinkingFund.Total3mKopecks, carSinking3m)
			sinkingFund.UnknownCount += forecast.UnknownCount + insUnknown
		}
		if forecast.Incomplete || insUnknown > 0 || staleOdo {
			if sinkingFund != nil {
				sinkingFund.IncompleteCarIDs = append(sinkingFund.IncompleteCarIDs, opt.ID)
			}
		} else {
			overview.Portfolio.Coverage.SinkingFundCompleteCars++
		}

		overview.Portfolio.Cars = append(overview.Portfolio.Cars, domain.GaragePortfolioCarRollup{
			CarID:                     opt.ID,
			CarName:                   opt.Name,
			AccessRole:                opt.AccessRole,
			CashKopecks:               cashSummary.TotalKopecks,
			AccrualKopecks:            carAccrualTotal,
			MarketKopecks:             carMarketDelta,
			SinkingFund3mKopecks:      carSinking3m,
			SinkingFundMonthlyKopecks: carSinkingMonthly,
		})
	}

	if accrual != nil {
		accrual.TotalWithMarketKopecks.Set(accrual.TotalKopecks)
		if accrual.MarketKopecks != nil {
			accrual.TotalWithMarketKopecks.Add(accrual.TotalWithMarketKopecks, accrual.MarketKopecks)
		}
	}
	if sinkingFund != nil {
		reserve := new(big.Int).Add(sinkingFund.Total3mKopecks, big.NewInt(2))
		sinkingFund.MonthlyReserveKopecks = reserve.Quo(reserve, big.NewInt(3))
	}

	domain.SortGarageCalendarEvents(overview.Calendar.Events)

	// 3. Lifecycle TCO Benchmarking (active + archived cars, with Cohort Alignment)
	var targetDays *int64
	var targetKm *int64
	if q.CohortMode == domain.GarageCohortEqualDays {
		for _, m := range metas {
			if m.fullDays > 0 && (targetDays == nil || m.fullDays < *targetDays) {
				v := m.fullDays
				targetDays = &v
			}
		}
		overview.Comparison.CohortTargetDays = targetDays
	} else if q.CohortMode == domain.GarageCohortEqualKm {
		for _, m := range metas {
			if m.fullDistanceKm != nil && *m.fullDistanceKm > 0 && (targetKm == nil || *m.fullDistanceKm < *targetKm) {
				v := *m.fullDistanceKm
				targetKm = &v
			}
		}
		overview.Comparison.CohortTargetKm = targetKm
	}

	for _, meta := range metas {
		bench, err := buildCarBenchmarkTx(s.IsPostgres(), ctx, tx, meta, q, today, currentMonth, monthDates, monthBaseline, targetDays, targetKm)
		if err != nil {
			return domain.GarageOverview{}, err
		}
		overview.Comparison.Cars = append(overview.Comparison.Cars, bench)
	}

	if len(comparisonCurrencies) <= 1 {
		totals := domain.ComputeTcoRatioOfSums(overview.Comparison.Cars)
		overview.Comparison.Totals = &totals
		overview.Comparison.SparklineSharedMaxKopecks = domain.SparklineSharedMax(overview.Comparison.Cars)
	}
	overview.Comparison.MinYear, overview.Comparison.MaxYear, overview.Comparison.NominalWarning = domain.ComparisonYearBounds(overview.Comparison.Cars)

	return overview, nil
}

func loadGarageCarMeta(ctx context.Context, tx *sql.Tx, opt domain.CarOption, today string) (garageCarMeta, error) {
	meta := garageCarMeta{option: opt}
	err := tx.QueryRowContext(ctx, `
		SELECT spec, odometer_km, odometer_updated_at, currency FROM cars WHERE id = ?`, opt.ID).
		Scan(&meta.spec, &meta.odometerKm, &meta.odometerUpdated, &meta.option.Currency)
	if err != nil {
		return meta, err
	}
	err = tx.QueryRowContext(ctx, `
		SELECT MAX(recorded_date) FROM odometer_readings WHERE car_id = ? AND recorded_date <= ?`, opt.ID, today).
		Scan(&meta.lastReadingDate)
	if err != nil {
		return meta, err
	}
	meta.trackingStart, err = queryTrackingStart(ctx, tx, opt.ID, today)
	if err != nil {
		return meta, err
	}
	if meta.trackingStart != nil {
		endDate := today
		if opt.ArchivedAt != nil && len(*opt.ArchivedAt) >= 10 {
			archivedDay := (*opt.ArchivedAt)[:10]
			if archivedDay >= *meta.trackingStart && archivedDay < endDate {
				endDate = archivedDay
			} else {
				var lastRecord *string
				if err := tx.QueryRowContext(ctx, `
					SELECT MAX(day) FROM (
						SELECT MAX(entry_date) AS day FROM expenses WHERE car_id = ? AND entry_date <= ?
						UNION ALL SELECT MAX(recorded_date) FROM odometer_readings WHERE car_id = ? AND recorded_date <= ?
						UNION ALL SELECT MAX(done_date) FROM service_logs WHERE car_id = ? AND done_date <= ?
					)`, opt.ID, today, opt.ID, today, opt.ID, today).Scan(&lastRecord); err == nil && lastRecord != nil && *lastRecord >= *meta.trackingStart {
					endDate = *lastRecord
				}
			}
		}
		meta.trackingEnd = &endDate
		meta.fullDays = domain.CalendarDaysBetween(*meta.trackingStart, endDate) + 1
		if meta.fullDays > 0 {
			meta.fullDistanceKm, err = queryDistance(ctx, tx, opt.ID, summaryDates{*meta.trackingStart, endDate}, summaryDates{})
			if err != nil {
				return meta, err
			}
		}
	}
	meta.option.Currency = domain.LedgerCurrency(meta.option.Currency)
	// Market history is priced in RUB.
	if meta.option.Currency == "RUB" {
		meta.marketWatch, err = queryMarketWatchTx(ctx, tx, opt.ID)
	}
	if err != nil {
		return meta, err
	}
	return meta, nil
}

func queryMarketWatchTx(ctx context.Context, tx *sql.Tx, carID domain.CarID) (*MarketWatch, error) {
	var watch MarketWatch
	var months []byte
	var updated int64
	err := tx.QueryRowContext(ctx, `
		SELECT model_id, make, model_name, year, months, updated_at_ns
		FROM car_market_watches WHERE car_id = ?`, carID).
		Scan(&watch.Model.ID, &watch.Model.Make, &watch.Model.Name, &watch.Year, &months, &updated)
	if errors.Is(err, sql.ErrNoRows) {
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

func marketChangeForWatch(cost *domain.OwnershipCost, watch *MarketWatch, now time.Time, currentMonth string, archived bool) *domain.MarketValueChange {
	if cost == nil || watch == nil || len(watch.Months) == 0 {
		return nil
	}
	stale := !archived && len(cost.Through) >= 7 && cost.Through[:7] == currentMonth && now.Sub(watch.UpdatedAt) >= 24*time.Hour
	quotes := make([]domain.MarketValueQuote, 0, len(watch.Months))
	for _, pt := range watch.Months {
		quotes = append(quotes, domain.MarketValueQuote{Month: pt.Month, PriceKopecks: pt.PriceKopecks})
	}
	return domain.OwnershipMarketChange(cost, stale, currentMonth, quotes)
}

func queryForecastWithPace(ctx context.Context, tx *sql.Tx, carID domain.CarID, odometerKm int64, odometerUpdated *string, today string) (domain.Forecast, domain.MileageForecast, error) {
	car := domain.Car{OdometerKm: odometerKm, OdometerUpdatedAt: odometerUpdated}
	pace, err := maintenanceMileageForecast(ctx, tx, carID, car, today)
	if err != nil {
		return domain.Forecast{}, domain.MileageForecast{}, err
	}
	rows, err := tx.QueryContext(ctx, `
		SELECT id, title, due_date, due_odometer_km, interval_months, interval_km,
			expected_amount_kopecks, `+maintenanceLastAmount+`
		FROM maintenance_items WHERE car_id = ?`, carID)
	if err != nil {
		return domain.Forecast{}, domain.MileageForecast{}, err
	}
	defer rows.Close()
	var items []domain.MaintenanceItem
	for rows.Next() {
		var item domain.MaintenanceItem
		if err := rows.Scan(&item.ID, &item.Title, &item.DueDate, &item.DueOdometerKm, &item.IntervalMonths, &item.IntervalKm,
			&item.ExpectedAmountKopecks, &item.LastAmountKopecks); err != nil {
			return domain.Forecast{}, domain.MileageForecast{}, err
		}
		items = append(items, domain.EvaluateMaintenance(item, car.OdometerKm, today))
	}
	if err := rows.Err(); err != nil {
		return domain.Forecast{}, domain.MileageForecast{}, err
	}
	domain.SortMaintenance(items)
	obligations, err := queryEstimatedObligations(ctx, tx, carID, today, items, false)
	if err != nil {
		return domain.Forecast{}, domain.MileageForecast{}, err
	}
	return domain.BuildForecast(items, pace, today, obligations...), pace, nil
}

func queryTireUsageForCalendar(ctx context.Context, tx *sql.Tx, pg bool, carID domain.CarID, today string) (*domain.TireSeason, []domain.TireUsageSummary, error) {
	var latestSeasonStr string
	var currentSeason *domain.TireSeason
	err := tx.QueryRowContext(ctx, `
		SELECT season FROM tire_changeovers WHERE car_id = ? ORDER BY date DESC, odometer_km DESC LIMIT 1`, carID).
		Scan(&latestSeasonStr)
	if err == nil {
		s := domain.TireSeason(latestSeasonStr)
		if s.Valid() {
			currentSeason = &s
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return nil, nil, err
	}

	rows, err := tx.QueryContext(ctx, `
		WITH stretches AS (
			SELECT season, date, odometer_km AS km,
				LEAD(date) OVER w AS next_date, LEAD(odometer_km) OVER w AS next_km
			FROM tire_changeovers WHERE car_id = ?1
			WINDOW w AS (ORDER BY date, odometer_km)
		), usage AS (
			SELECT season, date, km,
				CASE WHEN next_date <= ?2 THEN next_km ELSE (
					SELECT MAX(odometer_km) FROM odometer_readings
					WHERE car_id = ?1 AND recorded_date BETWEEN stretches.date AND ?2
				) END AS end_km, next_km
			FROM stretches WHERE date <= ?2
		)
		SELECT t.season, t.model, t.size, t.purchase_date, t.storage_location, t.purchase_expense_id, t.lifespan_km,
			COALESCE(SUM(`+sqlWearDistance(pg, "s.end_km")+`), 0)
		FROM tire_sets t
		LEFT JOIN usage s ON s.season = t.season AND (t.purchase_date IS NULL OR s.date >= t.purchase_date)
		WHERE t.car_id = ?1
		GROUP BY t.car_id, t.season
		ORDER BY t.season`, carID, today)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()

	var result []domain.TireUsageSummary
	for rows.Next() {
		var item domain.TireUsageSummary
		if err := rows.Scan(
			&item.Set.Season, &item.Set.Model, &item.Set.Size, &item.Set.PurchaseDate,
			&item.Set.StorageLocation, &item.Set.PurchaseExpenseID, &item.Set.LifespanKm,
			&item.UsedKm,
		); err != nil {
			return nil, nil, err
		}
		result = append(result, item)
	}
	return currentSeason, result, rows.Err()
}

func buildCarBenchmarkTx(
	pg bool,
	ctx context.Context,
	tx *sql.Tx,
	meta garageCarMeta,
	q GarageOverviewQuery,
	today, currentMonth string,
	monthDates, monthBaseline summaryDates,
	targetDays, targetKm *int64,
) (domain.GarageCarTcoBenchmark, error) {
	sparklineEnd := today
	if meta.trackingEnd != nil && *meta.trackingEnd < sparklineEnd {
		sparklineEnd = *meta.trackingEnd
	}
	sparkline, err := queryCarSparklineTx(ctx, tx, meta.option.ID, sparklineEnd)
	if err != nil {
		return domain.GarageCarTcoBenchmark{}, err
	}

	if meta.trackingStart == nil || meta.trackingEnd == nil || meta.fullDays <= 0 {
		return domain.BuildCarTcoBenchmark(
			meta.option.ID, meta.option.Name, meta.spec, meta.option.AccessRole, meta.option.ArchivedAt,
			nil, nil, 0, nil, q.CohortMode != domain.GarageCohortAll, sparkline,
		), nil
	}

	var tracked summaryDates
	var baseline summaryDates
	var days int64
	var cohortIncomplete bool
	var distOverride *int64

	switch q.CohortMode {
	case domain.GarageCohortMonth:
		days = trackingDays(monthDates, meta.trackingStart, min(today, *meta.trackingEnd))
		if days <= 0 {
			return domain.BuildCarTcoBenchmark(
				meta.option.ID, meta.option.Name, meta.spec, meta.option.AccessRole, meta.option.ArchivedAt,
				nil, nil, meta.fullDays, meta.fullDistanceKm, true, sparkline,
			), nil
		}
		tracked = summaryDates{max(monthDates.first, *meta.trackingStart), min(monthDates.last, min(today, *meta.trackingEnd))}
		baseline = monthBaseline

	case domain.GarageCohortEqualDays:
		end := *meta.trackingEnd
		if targetDays != nil && *targetDays > 0 {
			alignedEnd := domain.AddCalendarDays(*meta.trackingStart, *targetDays-1)
			if alignedEnd <= end {
				end = alignedEnd
			} else {
				cohortIncomplete = true
			}
		}
		tracked = summaryDates{*meta.trackingStart, end}
		days = domain.CalendarDaysBetween(tracked.first, tracked.last) + 1

	case domain.GarageCohortEqualKm:
		if targetKm == nil || *targetKm <= 0 || meta.fullDistanceKm == nil || *meta.fullDistanceKm < *targetKm {
			// Fall back to full window but mark cohortIncomplete.
			cohortIncomplete = true
			tracked = summaryDates{*meta.trackingStart, *meta.trackingEnd}
			days = meta.fullDays
		} else {
			alignedEnd, reachedDist, ok, err := queryDateForDistanceTx(ctx, tx, meta.option.ID, *meta.trackingStart, *meta.trackingEnd, *targetKm)
			if err != nil {
				return domain.GarageCarTcoBenchmark{}, err
			}
			if !ok {
				cohortIncomplete = true
				tracked = summaryDates{*meta.trackingStart, *meta.trackingEnd}
				days = meta.fullDays
			} else {
				tracked = summaryDates{*meta.trackingStart, alignedEnd}
				days = domain.CalendarDaysBetween(tracked.first, tracked.last) + 1
				distOverride = &reachedDist
				if reachedDist > *targetKm {
					cohortIncomplete = true
				}
			}
		}

	default: // GarageCohortAll
		tracked = summaryDates{*meta.trackingStart, *meta.trackingEnd}
		days = meta.fullDays
	}

	dist := distOverride
	if dist == nil {
		dist, err = queryDistance(ctx, tx, meta.option.ID, tracked, baseline)
		if err != nil {
			return domain.GarageCarTcoBenchmark{}, err
		}
	}
	oc, err := queryOwnershipCost(ctx, tx, pg, meta.option.ID, tracked, days, dist)
	if err != nil {
		return domain.GarageCarTcoBenchmark{}, err
	}
	mc := marketChangeForWatch(oc, meta.marketWatch, q.Now, currentMonth, meta.option.ArchivedAt != nil)

	return domain.BuildCarTcoBenchmark(
		meta.option.ID, meta.option.Name, meta.spec, meta.option.AccessRole, meta.option.ArchivedAt,
		oc, mc, meta.fullDays, meta.fullDistanceKm, cohortIncomplete, sparkline,
	), nil
}

// queryDateForDistanceTx finds the earliest odometer reading date where accumulated distance >= targetKm.
func queryDateForDistanceTx(ctx context.Context, tx *sql.Tx, carID domain.CarID, first, last string, targetKm int64) (string, int64, bool, error) {
	startKm, ok, err := querySummaryOdometer(ctx, tx, carID, summaryDates{first, last}, false)
	if err != nil || !ok {
		return "", 0, false, err
	}
	var reachedDate string
	var reachedKm int64
	err = tx.QueryRowContext(ctx, `
		SELECT recorded_date, odometer_km
		FROM odometer_readings
		WHERE car_id = ? AND recorded_date BETWEEN ? AND ? AND odometer_km >= ?
		ORDER BY recorded_date ASC, odometer_km ASC, id ASC
		LIMIT 1`, carID, first, last, startKm+targetKm).Scan(&reachedDate, &reachedKm)
	if errors.Is(err, sql.ErrNoRows) {
		return "", 0, false, nil
	}
	if err != nil {
		return "", 0, false, err
	}
	return reachedDate, reachedKm - startKm, true, nil
}

func queryCarSparklineTx(ctx context.Context, tx *sql.Tx, carID domain.CarID, anchorDate string) ([]domain.GarageSparklinePoint, error) {
	const count = 12
	if len(anchorDate) < 7 {
		return []domain.GarageSparklinePoint{}, nil
	}
	anchorMonth, err := domain.ParseMonth(anchorDate[:7])
	if err != nil {
		return []domain.GarageSparklinePoint{}, nil
	}
	first := anchorMonth.AddDate(0, 1-count, 0)
	lastDay := anchorMonth.AddDate(0, 1, -1)

	rows, err := tx.QueryContext(ctx, `
		SELECT substr(entry_date, 1, 7), amount_kopecks, refund_of_expense_id IS NOT NULL
		FROM expenses WHERE car_id = ? AND entry_date BETWEEN ? AND ?`,
		carID, first.Format(time.DateOnly), lastDay.Format(time.DateOnly))
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	points := make([]domain.GarageSparklinePoint, count)
	byMonth := make(map[string]*domain.GarageSparklinePoint, count)
	for i := range points {
		label := first.AddDate(0, i, 0).Format("2006-01")
		points[i] = domain.GarageSparklinePoint{Month: label, CashKopecks: new(big.Int)}
		byMonth[label] = &points[i]
	}
	for rows.Next() {
		var label string
		var kopecks int64
		var refund bool
		if err := rows.Scan(&label, &kopecks, &refund); err != nil {
			return nil, err
		}
		if refund {
			kopecks = -kopecks
		}
		if pt := byMonth[label]; pt != nil {
			pt.CashKopecks.Add(pt.CashKopecks, big.NewInt(kopecks))
		}
	}
	return points, rows.Err()
}

// Unused import guard for market.Point if needed.
var _ = market.Point{}
