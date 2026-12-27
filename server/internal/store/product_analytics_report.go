package store

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"checkin/server/internal/domain"
)

type ProductAnalyticsFilters struct {
	From    string `json:"from"`
	To      string `json:"to"`
	Source  string `json:"source"`
	Segment string `json:"segment"`
}

type ProductAnalyticsMetrics struct {
	ActiveUsers       int      `json:"activeUsers"`
	NewUsers          int      `json:"newUsers"`
	ContributingUsers int      `json:"contributingUsers"`
	Actions           int      `json:"actions"`
	ActivationRate    *float64 `json:"activationRate"`
}

type ProductAnalyticsDay struct {
	Date        string `json:"date"`
	ActiveUsers int    `json:"activeUsers"`
	NewUsers    int    `json:"newUsers"`
	Actions     int    `json:"actions"`
}

type ProductAnalyticsFunnelStep struct {
	Key            string   `json:"key"`
	Label          string   `json:"label"`
	Users          int      `json:"users"`
	ConversionRate *float64 `json:"conversionRate"`
}

type ProductAnalyticsOnboardingStep struct {
	Step           string   `json:"step"`
	Label          string   `json:"label"`
	Users          int      `json:"users"`
	CompletedUsers int      `json:"completedUsers"`
	SkippedUsers   int      `json:"skippedUsers"`
	AbandonedUsers int      `json:"abandonedUsers"`
	ConversionRate *float64 `json:"conversionRate"`
	DropoffRate    *float64 `json:"dropoffRate"`
}

type ProductAnalyticsAhaPath struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Users int    `json:"users"`
}

type ProductAnalyticsTourStats struct {
	ViewedUsers    int `json:"viewedUsers"`
	CompletedUsers int `json:"completedUsers"`
	DismissedUsers int `json:"dismissedUsers"`
}

type ProductAnalyticsRetention struct {
	Day           int      `json:"day"`
	EligibleUsers int      `json:"eligibleUsers"`
	ReturnedUsers int      `json:"returnedUsers"`
	Rate          *float64 `json:"rate"`
}

type ProductAnalyticsCohort struct {
	Date  string   `json:"date"`
	Users int      `json:"users"`
	D1    *float64 `json:"d1"`
	D7    *float64 `json:"d7"`
	D30   *float64 `json:"d30"`
}

type ProductAnalyticsEarlyActivation struct {
	EligibleUsers  int      `json:"eligibleUsers"`
	ActivatedUsers int      `json:"activatedUsers"`
	Rate           *float64 `json:"rate"`
}

type ProductAnalyticsChannelActivation struct {
	Key            string   `json:"key"`
	Label          string   `json:"label"`
	Users          int      `json:"users"`
	ActivatedUsers int      `json:"activatedUsers"`
	ActivationRate *float64 `json:"activationRate"`
}

type ProductAnalyticsEstimateReviews struct {
	Started               int      `json:"started"`
	Checked               int      `json:"checked"`
	ReportsShown          int      `json:"reportsShown"`
	SavesConfirmed        int      `json:"savesConfirmed"`
	CheckoutStarts        int      `json:"checkoutStarts"`
	PurchaseConfirmations int      `json:"purchaseConfirmations"`
	PaidReportsShown      int      `json:"paidReportsShown"`
	Reviews               int      `json:"reviews"`
	Reviewers             int      `json:"reviewers"`
	RepeatReviewers       int      `json:"repeatReviewers"`
	RepeatRate            *float64 `json:"repeatRate"`
}

type ProductAnalyticsReviewOrders struct {
	Created         int   `json:"created"`
	Paid            int   `json:"paid"`
	Buyers          int   `json:"buyers"`
	Ready           int   `json:"ready"`
	AwaitingReport  int   `json:"awaitingReport"`
	FullyRefunded   int   `json:"fullyRefunded"`
	GrossKopecks    int64 `json:"grossKopecks"`
	RefundedKopecks int64 `json:"refundedKopecks"`
	NetKopecks      int64 `json:"netKopecks"`
}

type ProductAnalyticsResponse struct {
	ReviewOrders ProductAnalyticsReviewOrders `json:"reviewOrders"`
	ProductAnalyticsFilters
	PreviousFrom      string                              `json:"previousFrom"`
	PreviousTo        string                              `json:"previousTo"`
	Timezone          string                              `json:"timezone"`
	CoverageStartedAt string                              `json:"coverageStartedAt"`
	Current           ProductAnalyticsMetrics             `json:"current"`
	Previous          ProductAnalyticsMetrics             `json:"previous"`
	Daily             []ProductAnalyticsDay               `json:"daily"`
	Funnel            []ProductAnalyticsFunnelStep        `json:"funnel"`
	OnboardingFunnel  []ProductAnalyticsOnboardingStep    `json:"onboardingFunnel"`
	AhaPaths          []ProductAnalyticsAhaPath           `json:"ahaPaths"`
	InterfaceTour     ProductAnalyticsTourStats           `json:"interfaceTour"`
	Retention         []ProductAnalyticsRetention         `json:"retention"`
	Cohorts           []ProductAnalyticsCohort            `json:"cohorts"`
	EarlyActivation   ProductAnalyticsEarlyActivation     `json:"activationWithinFiveMinutes"`
	UsefulRetention   []ProductAnalyticsRetention         `json:"usefulRetention"`
	ChannelActivation []ProductAnalyticsChannelActivation `json:"channelActivation"`
	AIModels          []domain.AIModelMetricRow           `json:"aiModels,omitempty"`
	EstimateReviews   ProductAnalyticsEstimateReviews     `json:"estimateReviews"`
}

// Audience queries use the same population definition. Source describes a channel
// used by the account by the end of the period, never marketing attribution.
// Segment membership is recalculated independently for the comparison period.
func productAnalyticsAudience(pg bool) string {
	return `WITH audience AS (
	SELECT u.id, u.created_at, substr(u.created_at, 1, 10) AS registered_day
	FROM users u
	WHERE u.telegram_id IS NOT NULL AND u.created_at < ?2
	  AND ` + sqlTimestamp(pg, "u.created_at", 0) + ` <= ` + sqlTimestamp(pg, "?5", 0) + `
	  AND (?4 = 'all' OR (?4 = 'new' AND substr(u.created_at, 1, 10) >= ?1)
	       OR (?4 = 'returning' AND substr(u.created_at, 1, 10) < ?1))
	  AND (?3 = 'all' OR EXISTS (
	      SELECT 1 FROM product_analytics_events seen
	      WHERE seen.user_id = u.id AND seen.source = ?3 AND seen.occurred_at < ?2
	        AND ` + sqlTimestamp(pg, "seen.occurred_at", 0) + ` <= ` + sqlTimestamp(pg, "?5", 0) + `
	  ))
), period_events AS (
	SELECT e.user_id, e.kind, substr(e.occurred_at, 1, 10) AS event_day
	FROM product_analytics_events e JOIN audience u ON u.id = e.user_id
	WHERE e.occurred_at >= ?1 AND e.occurred_at < ?2
	  AND ` + sqlTimestamp(pg, "e.occurred_at", 0) + ` <= ` + sqlTimestamp(pg, "?5", 0) + `
	  AND (?3 = 'all' OR e.source = ?3)
) `

}

func analyticsPercent(numerator, denominator int) *float64 {
	if denominator == 0 {
		return nil
	}
	value := float64(numerator) * 100 / float64(denominator)
	return &value
}

// ProductAnalytics reads one consistent snapshot; report requests neither create
// activity nor change collection coverage. All calendar boundaries are UTC.
func (s *OpsRepo) ProductAnalytics(ctx context.Context, filters ProductAnalyticsFilters, now time.Time) (ProductAnalyticsResponse, error) {
	result := ProductAnalyticsResponse{
		ProductAnalyticsFilters: filters, Timezone: "UTC",
		Daily: []ProductAnalyticsDay{}, Funnel: []ProductAnalyticsFunnelStep{},
		OnboardingFunnel: []ProductAnalyticsOnboardingStep{}, AhaPaths: []ProductAnalyticsAhaPath{},
		Retention: []ProductAnalyticsRetention{}, Cohorts: []ProductAnalyticsCohort{},
		ChannelActivation: defaultChannelActivation(),
	}
	from, err := time.Parse(time.DateOnly, filters.From)
	if err != nil {
		return result, fmt.Errorf("analytics from: %w", err)
	}
	to, err := time.Parse(time.DateOnly, filters.To)
	if err != nil {
		return result, fmt.Errorf("analytics to: %w", err)
	}
	days := int(to.Sub(from)/(24*time.Hour)) + 1
	if days < 1 || days > 90 {
		return result, fmt.Errorf("analytics period must contain 1 to 90 days")
	}
	previousFrom := from.AddDate(0, 0, -days)
	previousTo := from.AddDate(0, 0, -1)
	result.PreviousFrom, result.PreviousTo = previousFrom.Format(time.DateOnly), previousTo.Format(time.DateOnly)
	cutoff := now.UTC().Format(time.RFC3339Nano)
	toExclusive := to.AddDate(0, 0, 1).Format(time.DateOnly)
	currentArgs := []any{filters.From, toExclusive, filters.Source, filters.Segment, cutoff}
	previousArgs := []any{result.PreviousFrom, filters.From, filters.Source, filters.Segment, cutoff}
	// Keep all sections on one committed snapshot, including retention.
	reader := s.analyticsReader
	if reader == nil {
		reader = s.DB // Stores opened without server reader pools.
	}
	tx, err := reader.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return result, err
	}
	defer tx.Rollback()
	if err = tx.QueryRowContext(ctx, `SELECT started_at FROM product_analytics_meta WHERE id = 1`).Scan(&result.CoverageStartedAt); err != nil {
		return result, err
	}
	var population, repeating int
	result.Current, population, repeating, err = analyticsMetrics(ctx, tx, s.IsPostgres(), currentArgs)
	if err != nil {
		return result, err
	}
	result.Previous, _, _, err = analyticsMetrics(ctx, tx, s.IsPostgres(), previousArgs)
	if err != nil {
		return result, err
	}
	result.Funnel = []ProductAnalyticsFunnelStep{
		{Key: "registered", Label: "Аккаунты выбранной группы", Users: population, ConversionRate: analyticsPercent(population, population)},
		{Key: "first_action", Label: "Полезное действие", Users: result.Current.ContributingUsers, ConversionRate: analyticsPercent(result.Current.ContributingUsers, population)},
		{Key: "repeat_action", Label: "Повтор в другой день", Users: repeating, ConversionRate: analyticsPercent(repeating, result.Current.ContributingUsers)},
	}
	if result.OnboardingFunnel, result.AhaPaths, result.InterfaceTour, err = analyticsOnboarding(ctx, tx, s.IsPostgres(), currentArgs, population); err != nil {
		return result, err
	}
	if result.Daily, err = analyticsDaily(ctx, tx, s.IsPostgres(), currentArgs, from, days); err != nil {
		return result, err
	}
	today := now.UTC().Format(time.DateOnly)
	result.Retention, result.Cohorts, err = analyticsRetention(ctx, tx, s.IsPostgres(), currentArgs, result.CoverageStartedAt, today)
	if err != nil {
		return result, err
	}
	if result.EarlyActivation, err = analyticsEarlyActivation(ctx, tx, s.IsPostgres(), currentArgs, result.CoverageStartedAt); err != nil {
		return result, err
	}
	if result.UsefulRetention, err = analyticsUsefulRetention(ctx, tx, s.IsPostgres(), currentArgs, today); err != nil {
		return result, err
	}
	if result.ChannelActivation, err = analyticsChannelActivation(ctx, tx, s.IsPostgres(), currentArgs); err != nil {
		return result, err
	}
	if result.EstimateReviews, err = analyticsEstimateReviews(ctx, tx, s.IsPostgres(), currentArgs); err != nil {
		return result, err
	}
	if result.ReviewOrders, err = analyticsReviewOrders(ctx, tx, s.IsPostgres(), filters.From, toExclusive, cutoff); err != nil {
		return result, err
	}
	if result.AIModels, err = aiModelMetrics(ctx, tx, filters.From, toExclusive); err != nil {
		return result, err
	}
	return result, tx.Commit()
}

func defaultChannelActivation() []ProductAnalyticsChannelActivation {
	return []ProductAnalyticsChannelActivation{
		{Key: "telegram_first", Label: "Первый вход из Telegram"},
		{Key: "web_first", Label: "Первый вход с сайта"},
		{Key: "other_first", Label: "Другой первый канал"},
	}
}

// Registrations define the cohort. Allow the full five minutes even when
// registration is just before midnight on the final day of the report.
func analyticsEarlyActivation(ctx context.Context, tx *sql.Tx, pg bool, baseArgs []any, coverage string) (ProductAnalyticsEarlyActivation, error) {
	var result ProductAnalyticsEarlyActivation
	args := append(append([]any{}, baseArgs...), coverage)
	err := tx.QueryRowContext(ctx, productAnalyticsAudience(pg)+`
	SELECT COUNT(*), COUNT(*) FILTER (WHERE EXISTS (
		SELECT 1 FROM product_analytics_events e
		WHERE e.user_id = u.id AND e.kind = 'useful'
		  AND (?3 = 'all' OR e.source = ?3)
		  AND `+sqlTimestamp(pg, "e.occurred_at", 0)+` BETWEEN `+sqlTimestamp(pg, "u.created_at", 0)+` AND `+sqlTimestamp(pg, "u.created_at", 5)+`
	))
	FROM audience u
	WHERE u.registered_day >= ?1 AND `+sqlTimestamp(pg, "u.created_at", 0)+` >= `+sqlTimestamp(pg, "?6", 0)+`
	  AND `+sqlTimestamp(pg, "u.created_at", 5)+` <= `+sqlTimestamp(pg, "?5", 0)+``, args...).Scan(&result.EligibleUsers, &result.ActivatedUsers)
	result.Rate = analyticsPercent(result.ActivatedUsers, result.EligibleUsers)
	return result, err
}

// analyticsUsefulRetention is rolling, not exact-day. The anchor is the first
// useful action inside the selected period. A return is another useful action
// on a later UTC day within N days. Session opens do not count. The window
// counts only after its last day has ended.
func analyticsUsefulRetention(ctx context.Context, tx *sql.Tx, pg bool, baseArgs []any, today string) ([]ProductAnalyticsRetention, error) {
	var retention []ProductAnalyticsRetention
	args := append(append([]any{}, baseArgs...), today)
	rows, err := tx.QueryContext(ctx, productAnalyticsAudience(pg)+`,
	useful_days AS (
	    SELECT e.user_id, substr(e.occurred_at, 1, 10) AS event_day
	    FROM product_analytics_events e
	    JOIN audience u ON u.id = e.user_id
	    WHERE e.kind = 'useful'
	      AND `+sqlTimestamp(pg, "e.occurred_at", 0)+` <= `+sqlTimestamp(pg, "?5", 0)+`
	      AND (?3 = 'all' OR e.source = ?3)
	    GROUP BY e.user_id, event_day
	), anchors AS (
	    SELECT user_id, MIN(event_day) AS anchor_day
	    FROM useful_days
	    WHERE event_day >= ?1 AND event_day < ?2
	    GROUP BY user_id
	), horizons(day) AS (VALUES (7), (14), (30), (90))
	SELECT h.day,
	       COUNT(*) FILTER (WHERE `+sqlDatePlusDays(pg, "a.anchor_day", "h.day")+` < ?6),
	       COUNT(*) FILTER (WHERE `+sqlDatePlusDays(pg, "a.anchor_day", "h.day")+` < ?6 AND EXISTS (
	           SELECT 1 FROM useful_days d
	           WHERE d.user_id = a.user_id
	             AND d.event_day > a.anchor_day
	             AND d.event_day <= `+sqlDatePlusDays(pg, "a.anchor_day", "h.day")+`
	       ))
	FROM horizons h LEFT JOIN anchors a ON TRUE
	GROUP BY h.day ORDER BY h.day`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var day, eligible, returned int
		if err := rows.Scan(&day, &eligible, &returned); err != nil {
			return nil, err
		}
		retention = append(retention, ProductAnalyticsRetention{
			Day: day, EligibleUsers: eligible, ReturnedUsers: returned, Rate: analyticsPercent(returned, eligible),
		})
	}
	return retention, rows.Err()
}

// analyticsChannelActivation groups the audience by the first observed event.
// A Telegram bot or Mini App first event is Telegram-first. Activation is a
// useful action in the selected period on the filtered channel.
func analyticsChannelActivation(ctx context.Context, tx *sql.Tx, pg bool, args []any) ([]ProductAnalyticsChannelActivation, error) {
	result := defaultChannelActivation()
	index := map[string]int{"telegram": 0, "web": 1, "other": 2}
	rows, err := tx.QueryContext(ctx, productAnalyticsAudience(pg)+`,
	first_hits AS (
	    SELECT e.user_id, e.source
	    FROM product_analytics_events e
	    JOIN audience u ON u.id = e.user_id
	    WHERE `+sqlTimestamp(pg, "e.occurred_at", 0)+` <= `+sqlTimestamp(pg, "?5", 0)+`
	      AND e.occurred_at = (
	          SELECT MIN(earliest.occurred_at) FROM product_analytics_events earliest
	          WHERE earliest.user_id = e.user_id
	            AND `+sqlTimestamp(pg, "earliest.occurred_at", 0)+` <= `+sqlTimestamp(pg, "?5", 0)+`
	      )
	), first_channel AS (
	    SELECT user_id,
	           CASE
	               WHEN MAX(CASE WHEN source IN ('telegram', 'miniapp') THEN 1 ELSE 0 END) = 1 THEN 'telegram'
	               WHEN MAX(CASE WHEN source = 'web' THEN 1 ELSE 0 END) = 1 THEN 'web'
	               ELSE 'other'
	           END AS channel
	    FROM first_hits
	    GROUP BY user_id
	)
	SELECT channel, COUNT(*),
	       COUNT(*) FILTER (WHERE user_id IN (SELECT user_id FROM period_events WHERE kind = 'useful'))
	FROM first_channel
	GROUP BY channel`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var channel string
		var users, activated int
		if err := rows.Scan(&channel, &users, &activated); err != nil {
			return nil, err
		}
		if idx, ok := index[channel]; ok {
			result[idx].Users = users
			result[idx].ActivatedUsers = activated
			result[idx].ActivationRate = analyticsPercent(activated, users)
		}
	}
	return result, rows.Err()
}

// Orders have no acquisition channel. Group by creation date and report their
// current payment and fulfillment state, independent of browser observations.
func analyticsReviewOrders(ctx context.Context, tx *sql.Tx, pg bool, from, until, cutoff string) (ProductAnalyticsReviewOrders, error) {
	var result ProductAnalyticsReviewOrders
	err := tx.QueryRowContext(ctx, `
	SELECT COUNT(*), COUNT(*) FILTER (WHERE status='succeeded'),
	       COUNT(DISTINCT user_id) FILTER (WHERE status='succeeded'),
	       COUNT(*) FILTER (WHERE status='succeeded' AND refunded_kopecks<amount_kopecks AND report_json IS NOT NULL),
	       COUNT(*) FILTER (WHERE status='succeeded' AND refunded_kopecks<amount_kopecks AND report_json IS NULL),
	       COUNT(*) FILTER (WHERE status='succeeded' AND refunded_kopecks=amount_kopecks),
	       COALESCE(SUM(amount_kopecks) FILTER (WHERE status='succeeded'),0),
	       COALESCE(SUM(refunded_kopecks) FILTER (WHERE status='succeeded'),0)
	FROM review_orders
	WHERE sandbox=0 AND amount_kopecks>0 AND created_at>=? AND created_at<?
	  AND `+sqlTimestamp(pg, "created_at", 0)+` <= `+sqlTimestamp(pg, "?", 0), from, until, cutoff).Scan(
		&result.Created, &result.Paid, &result.Buyers, &result.Ready, &result.AwaitingReport,
		&result.FullyRefunded, &result.GrossKopecks, &result.RefundedKopecks)
	result.NetKopecks = result.GrossKopecks - result.RefundedKopecks
	return result, err
}

func analyticsEstimateReviews(ctx context.Context, tx *sql.Tx, pg bool, args []any) (ProductAnalyticsEstimateReviews, error) {
	var result ProductAnalyticsEstimateReviews
	err := tx.QueryRowContext(ctx, productAnalyticsAudience(pg)+`
	, estimate_flows AS (
	    SELECT r.user_id, r.car_id, r.surface, r.flow_key,
	           COUNT(*) FILTER (WHERE r.event = 'estimate_started') AS starts,
	           COUNT(*) FILTER (WHERE r.event = 'estimate_reviewed') AS checks,
	           COUNT(*) FILTER (WHERE r.event = 'estimate_report_shown') AS shown,
	           COUNT(*) FILTER (WHERE r.event = 'estimate_save_confirmed') AS saves,
	           COUNT(*) FILTER (WHERE r.event = 'estimate_checkout_started') AS checkouts,
	           COUNT(*) FILTER (WHERE r.event = 'estimate_purchase_confirmed') AS purchases,
	           COUNT(*) FILTER (WHERE r.event = 'estimate_paid_report_shown') AS delivered
	    FROM retention_events r
	    JOIN audience u ON u.id = r.user_id
	    WHERE r.event IN ('estimate_started', 'estimate_reviewed', 'estimate_report_shown', 'estimate_save_confirmed',
	                      'estimate_checkout_started', 'estimate_purchase_confirmed', 'estimate_paid_report_shown')
	      AND r.occurred_at >= ?1 AND r.occurred_at < ?2
	      AND `+sqlTimestamp(pg, "r.occurred_at", 0)+` <= `+sqlTimestamp(pg, "?5", 0)+`
	      AND (?3 = 'all' OR r.surface = ?3)
	    GROUP BY r.user_id, r.car_id, r.surface, r.flow_key
	), estimate_users AS (
	    SELECT user_id, SUM(checks) AS reviews,
	           COUNT(*) FILTER (WHERE starts > 0) AS started,
	           COUNT(*) FILTER (WHERE starts > 0 AND checks > 0) AS checked,
	           COUNT(*) FILTER (WHERE starts > 0 AND checks > 0 AND shown > 0) AS reports,
	           COUNT(*) FILTER (WHERE starts > 0 AND checks > 0 AND shown > 0 AND saves > 0) AS confirmed,
	           COUNT(*) FILTER (WHERE checkouts > 0) AS checkout_starts,
	           COUNT(*) FILTER (WHERE purchases > 0) AS purchase_confirmations,
	           COUNT(*) FILTER (WHERE delivered > 0) AS paid_reports
	    FROM estimate_flows GROUP BY user_id
	)
	SELECT COALESCE(SUM(reviews), 0), COUNT(*) FILTER (WHERE reviews > 0), COUNT(*) FILTER (WHERE reviews > 1),
	       COALESCE(SUM(started), 0), COALESCE(SUM(checked), 0), COALESCE(SUM(reports), 0), COALESCE(SUM(confirmed), 0),
	       COALESCE(SUM(checkout_starts), 0), COALESCE(SUM(purchase_confirmations), 0), COALESCE(SUM(paid_reports), 0)
	FROM estimate_users`, args...).Scan(&result.Reviews, &result.Reviewers, &result.RepeatReviewers,
		&result.Started, &result.Checked, &result.ReportsShown, &result.SavesConfirmed,
		&result.CheckoutStarts, &result.PurchaseConfirmations, &result.PaidReportsShown)
	if err != nil {
		return result, err
	}
	result.RepeatRate = analyticsPercent(result.RepeatReviewers, result.Reviewers)
	return result, nil
}

func analyticsMetrics(ctx context.Context, tx *sql.Tx, pg bool, args []any) (ProductAnalyticsMetrics, int, int, error) {
	var metrics ProductAnalyticsMetrics
	var population, repeating int
	err := tx.QueryRowContext(ctx, productAnalyticsAudience(pg)+`
	SELECT (SELECT COUNT(*) FROM audience),
	       (SELECT COUNT(*) FROM audience WHERE registered_day >= ?1),
	       (SELECT COUNT(DISTINCT user_id) FROM period_events),
	       (SELECT COUNT(DISTINCT user_id) FROM period_events WHERE kind = 'useful'),
	       (SELECT COUNT(*) FROM period_events WHERE kind = 'useful'),
	       (SELECT COUNT(*) FROM (
	           SELECT user_id FROM period_events WHERE kind = 'useful'
	           GROUP BY user_id HAVING COUNT(DISTINCT event_day) > 1
	       ))`, args...).Scan(&population, &metrics.NewUsers, &metrics.ActiveUsers, &metrics.ContributingUsers, &metrics.Actions, &repeating)
	metrics.ActivationRate = analyticsPercent(metrics.ContributingUsers, population)
	return metrics, population, repeating, err
}

func analyticsDaily(ctx context.Context, tx *sql.Tx, pg bool, args []any, from time.Time, days int) ([]ProductAnalyticsDay, error) {
	result := make([]ProductAnalyticsDay, days)
	byDate := make(map[string]int, days)
	for i := range result {
		result[i].Date = from.AddDate(0, 0, i).Format(time.DateOnly)
		byDate[result[i].Date] = i
	}
	rows, err := tx.QueryContext(ctx, productAnalyticsAudience(pg)+`
	SELECT day, SUM(active), SUM(registrations), SUM(actions) FROM (
	    SELECT event_day AS day, COUNT(DISTINCT user_id) AS active, 0 AS registrations,
	           COUNT(*) FILTER (WHERE kind = 'useful') AS actions
	    FROM period_events GROUP BY event_day
	    UNION ALL
	    SELECT registered_day AS day, 0, COUNT(*), 0
	    FROM audience WHERE registered_day >= ?1 GROUP BY registered_day
	) GROUP BY day`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var point ProductAnalyticsDay
		if err := rows.Scan(&point.Date, &point.ActiveUsers, &point.NewUsers, &point.Actions); err != nil {
			return nil, err
		}
		if index, ok := byDate[point.Date]; ok {
			result[index] = point
		}
	}
	return result, rows.Err()
}

func analyticsRetention(ctx context.Context, tx *sql.Tx, pg bool, baseArgs []any, coverage, today string) ([]ProductAnalyticsRetention, []ProductAnalyticsCohort, error) {
	retention := []ProductAnalyticsRetention{{Day: 1}, {Day: 7}, {Day: 30}}
	cohorts := []ProductAnalyticsCohort{}
	args := append(append([]any{}, baseArgs...), coverage, today)
	rows, err := tx.QueryContext(ctx, productAnalyticsAudience(pg)+`,
	cohort_users AS (
	    SELECT * FROM audience WHERE registered_day >= ?1
	      AND `+sqlTimestamp(pg, "created_at", 0)+` >= `+sqlTimestamp(pg, "?6", 0)+`
	), horizons(day) AS (VALUES (1), (7), (30))
	SELECT u.registered_day, h.day, COUNT(*) AS users,
	       COUNT(*) FILTER (WHERE `+sqlDatePlusDays(pg, "u.registered_day", "h.day")+` < ?7) AS eligible,
	       COUNT(*) FILTER (WHERE `+sqlDatePlusDays(pg, "u.registered_day", "h.day")+` < ?7 AND EXISTS (
	           SELECT 1 FROM product_analytics_events e
	           WHERE e.user_id = u.id AND (?3 = 'all' OR e.source = ?3)
	             AND e.occurred_at >= `+sqlDatePlusDays(pg, "u.registered_day", "h.day")+`
	             AND e.occurred_at < `+sqlDatePlusDays(pg, "u.registered_day", "(h.day + 1)")+`
	             AND `+sqlTimestamp(pg, "e.occurred_at", 0)+` <= `+sqlTimestamp(pg, "?5", 0)+`
	       )) AS returned
	FROM cohort_users u CROSS JOIN horizons h
	GROUP BY u.registered_day, h.day ORDER BY u.registered_day, h.day`, args...)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var date string
		var day, users, eligible, returned int
		if err := rows.Scan(&date, &day, &users, &eligible, &returned); err != nil {
			return nil, nil, err
		}
		if len(cohorts) == 0 || cohorts[len(cohorts)-1].Date != date {
			cohorts = append(cohorts, ProductAnalyticsCohort{Date: date, Users: users})
		}
		cohort := &cohorts[len(cohorts)-1]
		var index int
		switch day {
		case 1:
			cohort.D1 = analyticsPercent(returned, eligible)
		case 7:
			index = 1
			cohort.D7 = analyticsPercent(returned, eligible)
		case 30:
			index = 2
			cohort.D30 = analyticsPercent(returned, eligible)
		}
		retention[index].EligibleUsers += eligible
		retention[index].ReturnedUsers += returned
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}
	for i := range retention {
		retention[i].Rate = analyticsPercent(retention[i].ReturnedUsers, retention[i].EligibleUsers)
	}
	return retention, cohorts, nil
}

func analyticsOnboarding(ctx context.Context, tx *sql.Tx, pg bool, args []any, population int) ([]ProductAnalyticsOnboardingStep, []ProductAnalyticsAhaPath, ProductAnalyticsTourStats, error) {
	funnel := []ProductAnalyticsOnboardingStep{
		{Step: domain.OnboardingStepWelcome, Label: "Приветствие"},
		{Step: domain.OnboardingStepCarProfile, Label: "Профиль авто"},
		{Step: domain.OnboardingStepAhaPrompt, Label: "Выбор первого шага"},
		{Step: domain.OnboardingStepFirstAction, Label: "Первое действие"},
	}
	stepIndex := map[string]int{
		domain.OnboardingStepWelcome:     0,
		domain.OnboardingStepCarProfile:  1,
		domain.OnboardingStepAhaPrompt:   2,
		domain.OnboardingStepFirstAction: 3,
	}
	rows, err := tx.QueryContext(ctx, productAnalyticsAudience(pg)+`,
	period_onboarding AS (
	    SELECT o.user_id, o.step, o.outcome, o.occurred_at
	    FROM onboarding_events o JOIN audience u ON u.id = o.user_id
	    WHERE o.occurred_at >= ?1 AND o.occurred_at < ?2
	      AND `+sqlTimestamp(pg, "o.occurred_at", 0)+` <= `+sqlTimestamp(pg, "?5", 0)+`
	      AND (?3 = 'all' OR o.source = ?3)
	), aha_cohort AS (
	    SELECT user_id, MIN(`+sqlTimestamp(pg, "occurred_at", 0)+`) AS reached_at
	    FROM period_onboarding WHERE step = 'aha_prompt'
	    GROUP BY user_id
	), step_events AS (
	    SELECT user_id, step, outcome
	    FROM period_onboarding
	    WHERE step IN ('welcome', 'car_profile', 'aha_prompt')
	    UNION ALL
	    SELECT c.user_id, 'first_action' AS step, 'completed' AS outcome
	    FROM aha_cohort c
	    WHERE EXISTS (
	        SELECT 1 FROM product_analytics_events e
	        WHERE e.user_id = c.user_id AND e.kind = 'useful'
	          AND `+sqlTimestamp(pg, "e.occurred_at", 0)+` >= c.reached_at AND e.occurred_at < ?2
	          AND `+sqlTimestamp(pg, "e.occurred_at", 0)+` <= `+sqlTimestamp(pg, "?5", 0)+`
	          AND (?3 = 'all' OR e.source = ?3)
	          AND NOT EXISTS (
	              SELECT 1 FROM product_analytics_events earlier
	              WHERE earlier.user_id = e.user_id AND earlier.kind = 'useful'
	                AND `+sqlTimestamp(pg, "earlier.occurred_at", 0)+` < `+sqlTimestamp(pg, "e.occurred_at", 0)+`
	          )
	    )
	), user_steps AS (
	    SELECT step, user_id,
	           MAX(CASE
	               WHEN outcome = 'completed' THEN 1
	               WHEN step = 'aha_prompt' AND outcome = 'action_selected' THEN 1
	               ELSE 0
	           END) AS is_completed,
	           MAX(CASE WHEN outcome = 'skipped' THEN 1 ELSE 0 END) AS is_skipped,
	           MAX(CASE WHEN outcome = 'abandoned' THEN 1 ELSE 0 END) AS is_abandoned
	    FROM step_events
	    GROUP BY step, user_id
	)
	SELECT step,
	       COUNT(*),
	       COUNT(*) FILTER (WHERE is_completed = 1),
	       COUNT(*) FILTER (WHERE is_completed = 0 AND is_skipped = 1),
	       COUNT(*) FILTER (WHERE is_completed = 0 AND is_skipped = 0 AND is_abandoned = 1)
	FROM user_steps
	GROUP BY step`, args...)
	if err != nil {
		return nil, nil, ProductAnalyticsTourStats{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var step string
		var users, completed, skipped, abandoned int
		if err := rows.Scan(&step, &users, &completed, &skipped, &abandoned); err != nil {
			return nil, nil, ProductAnalyticsTourStats{}, err
		}
		if idx, ok := stepIndex[step]; ok {
			funnel[idx].Users = users
			funnel[idx].CompletedUsers = completed
			funnel[idx].SkippedUsers = skipped
			funnel[idx].AbandonedUsers = abandoned
		}
	}
	if err := rows.Err(); err != nil {
		return nil, nil, ProductAnalyticsTourStats{}, err
	}
	prevUsers := population
	for i := range funnel {
		funnel[i].ConversionRate = analyticsPercent(funnel[i].Users, prevUsers)
		funnel[i].DropoffRate = analyticsPercent(funnel[i].SkippedUsers+funnel[i].AbandonedUsers, funnel[i].Users)
		prevUsers = funnel[i].Users
	}

	ahaPaths := []ProductAnalyticsAhaPath{
		{Key: domain.OnboardingDetailReceipt, Label: "Фото чека"},
		{Key: domain.OnboardingDetailLastOrder, Label: "Заказ-наряд"},
		{Key: domain.OnboardingDetailBank, Label: "Выписка из банка"},
		{Key: domain.OnboardingDetailManual, Label: "Вручную"},
	}
	ahaIndex := map[string]int{
		domain.OnboardingDetailReceipt:   0,
		domain.OnboardingDetailLastOrder: 1,
		domain.OnboardingDetailBank:      2,
		domain.OnboardingDetailManual:    3,
	}
	ahaRows, err := tx.QueryContext(ctx, productAnalyticsAudience(pg)+`
	SELECT o.detail, COUNT(DISTINCT o.user_id)
	FROM onboarding_events o JOIN audience u ON u.id = o.user_id
	WHERE o.occurred_at >= ?1 AND o.occurred_at < ?2
	  AND `+sqlTimestamp(pg, "o.occurred_at", 0)+` <= `+sqlTimestamp(pg, "?5", 0)+`
	  AND (?3 = 'all' OR o.source = ?3)
	  AND o.step = 'aha_prompt' AND o.outcome = 'action_selected'
	  AND o.detail IN ('receipt', 'last_order', 'bank', 'manual')
	GROUP BY o.detail`, args...)
	if err != nil {
		return nil, nil, ProductAnalyticsTourStats{}, err
	}
	defer ahaRows.Close()
	for ahaRows.Next() {
		var key string
		var users int
		if err := ahaRows.Scan(&key, &users); err != nil {
			return nil, nil, ProductAnalyticsTourStats{}, err
		}
		if idx, ok := ahaIndex[key]; ok {
			ahaPaths[idx].Users = users
		}
	}
	if err := ahaRows.Err(); err != nil {
		return nil, nil, ProductAnalyticsTourStats{}, err
	}

	var tour ProductAnalyticsTourStats
	if err := tx.QueryRowContext(ctx, productAnalyticsAudience(pg)+`
	SELECT COUNT(DISTINCT CASE WHEN o.outcome = 'viewed' THEN o.user_id END),
	       COUNT(DISTINCT CASE WHEN o.outcome = 'completed' THEN o.user_id END),
	       COUNT(DISTINCT CASE WHEN o.outcome = 'dismissed' THEN o.user_id END)
	FROM onboarding_events o JOIN audience u ON u.id = o.user_id
	WHERE o.occurred_at >= ?1 AND o.occurred_at < ?2
	  AND `+sqlTimestamp(pg, "o.occurred_at", 0)+` <= `+sqlTimestamp(pg, "?5", 0)+`
	  AND (?3 = 'all' OR o.source = ?3)
	  AND o.step = 'interface_tour'`, args...).Scan(&tour.ViewedUsers, &tour.CompletedUsers, &tour.DismissedUsers); err != nil {
		return nil, nil, ProductAnalyticsTourStats{}, err
	}
	return funnel, ahaPaths, tour, nil
}
