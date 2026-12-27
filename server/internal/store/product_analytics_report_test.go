package store

import (
	"fmt"
	"math"
	"testing"
	"time"
)

func productReportFixture(t *testing.T) (*Store, time.Time) {
	t.Helper()
	db := openStoreForCarTest(t)
	if _, err := db.DB.ExecContext(t.Context(), `UPDATE product_analytics_meta SET started_at = '2026-10-01T00:00:00Z' WHERE id = 1`); err != nil {
		t.Fatal(err)
	}
	registrations := []string{"2026-10-25", "2026-11-01", "2026-11-05", "2026-11-10", "2026-09-01", "2026-11-11"}
	for i, date := range registrations {
		if _, err := db.DB.ExecContext(t.Context(), `INSERT INTO users (id, telegram_id, created_at, updated_at) VALUES (?, ?, ?, ?)`, i+10, i+100, date+"T10:00:00Z", date+"T10:00:00Z"); err != nil {
			t.Fatal(err)
		}
	}
	type event struct {
		user               int
		date, kind, source string
	}
	events := []event{
		{10, "2026-10-25", "useful", "web"},
		{10, "2026-11-02", "useful", "web"}, {10, "2026-11-02", "useful", "web"},
		{10, "2026-11-03", "useful", "web"}, {10, "2026-11-02", "activity", "telegram"},
		{11, "2026-11-01", "useful", "web"}, {11, "2026-11-02", "activity", "web"},
		{11, "2026-11-08", "activity", "telegram"}, {11, "2026-11-10", "useful", "telegram"},
		{12, "2026-11-05", "activity", "web"}, {12, "2026-11-06", "activity", "web"},
		{13, "2026-11-10", "activity", "telegram"}, {13, "2026-11-11", "activity", "telegram"},
		{14, "2026-11-02", "activity", "web"}, {15, "2026-11-11", "activity", "web"},
	}
	for i, event := range events {
		if _, err := db.DB.ExecContext(t.Context(), `INSERT INTO product_analytics_events(user_id, kind, source, occurred_at, event_key) VALUES (?, ?, ?, ?, ?)`, event.user, event.kind, event.source, event.date+"T12:00:00Z", fmt.Sprintf("fixture:%d", i)); err != nil {
			t.Fatal(err)
		}
	}
	return db, time.Date(2026, 11, 12, 12, 0, 0, 0, time.UTC)
}

func productReport(t *testing.T, db *Store, now time.Time, source, segment string) ProductAnalyticsResponse {
	t.Helper()
	report, err := db.ProductAnalytics(t.Context(), ProductAnalyticsFilters{From: "2026-11-01", To: "2026-11-10", Source: source, Segment: segment}, now)
	if err != nil {
		t.Fatal(err)
	}
	return report
}

func assertAnalyticsRate(t *testing.T, got *float64, want float64) {
	t.Helper()
	if got == nil || math.Abs(*got-want) > 0.00001 {
		t.Fatalf("rate = %v, want %v", got, want)
	}
}

func TestProductAnalyticsCountsAndComparison(t *testing.T) {
	t.Parallel()
	db, now := productReportFixture(t)
	report := productReport(t, db, now, "all", "all")
	if report.PreviousFrom != "2026-10-22" || report.PreviousTo != "2026-10-31" || report.Timezone != "UTC" || len(report.Daily) != 10 {
		t.Fatalf("periods = %+v", report)
	}
	metrics := report.Current
	if metrics.ActiveUsers != 5 || metrics.NewUsers != 3 || metrics.ContributingUsers != 2 || metrics.Actions != 5 {
		t.Fatalf("metrics = %+v", metrics)
	}
	assertAnalyticsRate(t, metrics.ActivationRate, 40)
	previous := report.Previous
	if previous.ActiveUsers != 1 || previous.NewUsers != 1 || previous.ContributingUsers != 1 || previous.Actions != 1 {
		t.Fatalf("previous = %+v", previous)
	}
	if report.Funnel[0].Users != 5 || report.Funnel[1].Users != 2 || report.Funnel[2].Users != 2 {
		t.Fatalf("funnel = %+v", report.Funnel)
	}
	assertAnalyticsRate(t, report.Funnel[2].ConversionRate, 100)
	// An account with multiple writes and two channels remains one daily active user.
	day := report.Daily[1]
	if day.Date != "2026-11-02" || day.ActiveUsers != 3 || day.Actions != 2 || day.NewUsers != 0 {
		t.Fatalf("daily duplicate accounting = %+v", day)
	}
	if report.Daily[3].ActiveUsers != 0 || report.Daily[3].Actions != 0 {
		t.Fatalf("missing day not zero-filled: %+v", report.Daily[3])
	}
}

func TestProductAnalyticsSourceAndSegment(t *testing.T) {
	t.Parallel()
	db, now := productReportFixture(t)
	for _, test := range []struct {
		source, segment                                           string
		audience, active, newUsers, contributors, actions, repeat int
	}{
		{"web", "all", 4, 4, 2, 2, 4, 1},
		{"telegram", "all", 3, 3, 2, 1, 1, 0},
		{"all", "new", 3, 3, 3, 1, 2, 1},
		{"all", "returning", 2, 2, 0, 1, 3, 1},
		{"mcp", "all", 0, 0, 0, 0, 0, 0},
	} {
		t.Run(test.source+"/"+test.segment, func(t *testing.T) {
			report := productReport(t, db, now, test.source, test.segment)
			metrics := report.Current
			if report.Funnel[0].Users != test.audience || metrics.ActiveUsers != test.active || metrics.NewUsers != test.newUsers || metrics.ContributingUsers != test.contributors || metrics.Actions != test.actions || report.Funnel[2].Users != test.repeat {
				t.Fatalf("unexpected filtered report: %+v", report)
			}
			if test.audience == 0 && metrics.ActivationRate != nil {
				t.Fatal("empty population must not display 0% conversion")
			}
			if test.segment == "returning" && (len(report.Cohorts) != 0 || report.Retention[0].Rate != nil) {
				t.Fatal("returning segment must not invent new registration cohorts")
			}
		})
	}
	// Comparison segment is recalculated around its own start: user 10 was new
	// in October, so it must not be a returning account in the previous period.
	if report := productReport(t, db, now, "all", "returning"); report.Previous.ActiveUsers != 0 {
		t.Fatalf("previous segment reused current membership: %+v", report.Previous)
	}
}

func TestProductAnalyticsRetentionMaturityAndChannels(t *testing.T) {
	t.Parallel()
	db, now := productReportFixture(t)
	report := productReport(t, db, now, "all", "all")
	if len(report.Cohorts) != 3 {
		t.Fatalf("cohorts = %+v", report.Cohorts)
	}
	d1, d7, d30 := report.Retention[0], report.Retention[1], report.Retention[2]
	if d1.EligibleUsers != 3 || d1.ReturnedUsers != 3 || d7.EligibleUsers != 1 || d7.ReturnedUsers != 1 || d30.EligibleUsers != 0 || d30.Rate != nil {
		t.Fatalf("retention = %+v", report.Retention)
	}
	assertAnalyticsRate(t, d1.Rate, 100)
	assertAnalyticsRate(t, d7.Rate, 100)
	if report.Cohorts[1].D7 != nil || report.Cohorts[2].D30 != nil {
		t.Fatal("incomplete target day must be null rather than zero")
	}
	web := productReport(t, db, now, "web", "all")
	if web.Retention[1].EligibleUsers != 1 || web.Retention[1].ReturnedUsers != 0 {
		t.Fatalf("channel retention must not credit Telegram return to web: %+v", web.Retention)
	}
	assertAnalyticsRate(t, web.Retention[1].Rate, 0)
	// A return later than the selected registration period still counts.
	assertAnalyticsRate(t, report.Cohorts[2].D1, 100)
	// The entire current UTC day is excluded, even when a return already exists.
	report = productReport(t, db, now.AddDate(0, 0, -1), "all", "all")
	if report.Retention[0].EligibleUsers != 2 || report.Cohorts[2].D1 != nil {
		t.Fatalf("today was treated as a completed retention day: %+v", report.Retention)
	}
}

func TestProductAnalyticsCoverageAndAsOfCutoff(t *testing.T) {
	t.Parallel()
	db, now := productReportFixture(t)
	if _, err := db.DB.ExecContext(t.Context(), `UPDATE product_analytics_meta SET started_at = '2026-11-01T11:00:00Z' WHERE id = 1`); err != nil {
		t.Fatal(err)
	}
	report := productReport(t, db, now, "all", "all")
	if report.Current.NewUsers != 3 || len(report.Cohorts) != 2 || report.Cohorts[0].Date != "2026-11-05" || report.Retention[1].EligibleUsers != 0 {
		t.Fatalf("pre-collection registration entered retention: %+v", report)
	}
	// Future timestamps are ignored even inside the selected calendar day.
	if _, err := db.DB.ExecContext(t.Context(), `INSERT INTO product_analytics_events (user_id, kind, source, occurred_at, event_key) VALUES (10, 'useful', 'mcp', '2026-11-12T12:00:00.900Z', 'future')`); err != nil {
		t.Fatal(err)
	}
	report, err := db.ProductAnalytics(t.Context(), ProductAnalyticsFilters{From: "2026-11-12", To: "2026-11-12", Source: "mcp", Segment: "all"}, now)
	if err != nil {
		t.Fatal(err)
	}
	if report.Current.Actions != 0 || report.Funnel[0].Users != 0 {
		t.Fatalf("future event entered report: %+v", report)
	}
	// RFC3339 timestamps with fractions sort before the same second's Z; use a
	// temporal comparison to preserve the as-of boundary.
	report, err = db.ProductAnalytics(t.Context(), ProductAnalyticsFilters{From: "2026-11-12", To: "2026-11-12", Source: "mcp", Segment: "all"}, now.Add(time.Second))
	if err != nil || report.Current.Actions != 1 {
		t.Fatalf("observed fractional-second event missing: %+v, %v", report, err)
	}
}

func TestProductAnalyticsRollingUsefulRetentionAndTelegramFirst(t *testing.T) {
	t.Parallel()
	db, now := productReportFixture(t)
	// A Mini App useful pair must not be credited to web, and an activity open
	// inside the window must not count as a useful return.
	for i, event := range []struct {
		user         int
		date, source string
	}{
		{13, "2026-11-04", "miniapp"},
		{13, "2026-11-06", "miniapp"},
	} {
		if _, err := db.DB.ExecContext(t.Context(), `INSERT INTO product_analytics_events(user_id, kind, source, occurred_at, event_key) VALUES (?, 'useful', ?, ?, ?)`, event.user, event.source, event.date+"T12:00:00Z", fmt.Sprintf("miniapp:%d", i)); err != nil {
			t.Fatal(err)
		}
	}
	report := productReport(t, db, now, "all", "all")
	d7, d30 := report.UsefulRetention[0], report.UsefulRetention[2]
	if d7.Day != 7 || d7.EligibleUsers != 3 || d7.ReturnedUsers != 2 || d30.Day != 30 || d30.EligibleUsers != 0 || d30.Rate != nil {
		t.Fatalf("useful retention = %+v", report.UsefulRetention)
	}
	assertAnalyticsRate(t, d7.Rate, 200.0/3)
	web := productReport(t, db, now, "web", "all")
	if web.UsefulRetention[0].EligibleUsers != 2 || web.UsefulRetention[0].ReturnedUsers != 1 {
		t.Fatalf("web useful retention credited Mini App: %+v", web.UsefulRetention)
	}
	mini := productReport(t, db, now, "miniapp", "all")
	if mini.Current.Actions != 2 || mini.UsefulRetention[0].EligibleUsers != 1 || mini.UsefulRetention[0].ReturnedUsers != 1 {
		t.Fatalf("miniapp channel = actions %d retention %+v", mini.Current.Actions, mini.UsefulRetention)
	}
	assertAnalyticsRate(t, mini.UsefulRetention[0].Rate, 100)

	if len(report.ChannelActivation) != 3 {
		t.Fatalf("activation = %+v", report.ChannelActivation)
	}
	telegram, site, other := report.ChannelActivation[0], report.ChannelActivation[1], report.ChannelActivation[2]
	if telegram.Key != "telegram_first" || telegram.Users != 1 || telegram.ActivatedUsers != 1 || site.Users != 4 || site.ActivatedUsers != 2 || other.Users != 0 || other.ActivationRate != nil {
		t.Fatalf("channel activation = %+v", report.ChannelActivation)
	}
	assertAnalyticsRate(t, telegram.ActivationRate, 100)
	assertAnalyticsRate(t, site.ActivationRate, 50)
}

func TestProductAnalyticsReviewOrders(t *testing.T) {
	t.Parallel()
	db, now := productReportFixture(t)
	car := provisionTestCar(t, db, 97001)
	ctx := WithActor(t.Context(), car.scope.UserID)
	insert := func(key, status, at string, amount, refunded, sandbox int, report any) {
		t.Helper()
		estimate, _, err := car.SaveEstimate(ctx, SaveEstimateInput{Text: "Oil 990"}, key)
		if err != nil {
			t.Fatal(err)
		}
		_, err = db.DB.ExecContext(ctx, `INSERT INTO review_orders
			(car_id, estimate_id, user_id, order_key, payment_id, price_id, link_id, generation, status, created_at, amount_kopecks, refunded_kopecks, sandbox, report_json)
			VALUES (?, ?, ?, ?, ?, 'price', 'link', 1, ?, ?, ?, ?, ?, ?)`,
			car.scope.CarID, estimate.ID, car.scope.UserID, key, key, status, at, amount, refunded, sandbox, report)
		if err != nil {
			t.Fatal(err)
		}
	}
	const at = "2026-11-01T00:00:00Z"
	insert("ready", "succeeded", at, 19900, 500, 0, "{}")
	insert("waiting", "succeeded", at, 9900, 0, 0, nil)
	insert("returned", "succeeded", at, 19900, 19900, 0, "{}")
	insert("pending", "pending", at, 19900, 0, 0, nil)
	insert("cancel", "canceled", at, 19900, 0, 0, nil)
	insert("test", "succeeded", at, 19900, 0, 1, "{}")
	insert("legacy", "succeeded", at, 0, 0, 0, nil)
	insert("after", "succeeded", "2026-11-11T00:00:00Z", 19900, 0, 0, nil)
	insert("before", "succeeded", "2026-10-31T23:59:59Z", 19900, 0, 0, nil)
	want := ProductAnalyticsReviewOrders{
		Created: 5, Paid: 3, Buyers: 1, Ready: 1, AwaitingReport: 1, FullyRefunded: 1,
		GrossKopecks: 49700, RefundedKopecks: 20400, NetKopecks: 29300,
	}
	for _, source := range []string{"all", "miniapp"} {
		if got := productReport(t, db, now, source, "returning").ReviewOrders; got != want {
			t.Errorf("%s order totals = %+v, want %+v", source, got, want)
		}
	}
}

func TestProductAnalyticsEstimateReviews(t *testing.T) {
	t.Parallel()
	db, now := productReportFixture(t)
	if _, err := db.DB.ExecContext(t.Context(), `INSERT INTO product_analytics_events(user_id, kind, source, occurred_at, event_key) VALUES (11, 'activity', 'miniapp', '2026-11-05T11:00:00Z', 'miniapp-activity')`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(t.Context(), `INSERT INTO retention_events (event_key, user_id, event, surface, occurred_at, flow_key) VALUES
		('s1', 10, 'estimate_started', 'web', '2026-11-03T11:59:00Z', 'a'),
		('s2', 10, 'estimate_started', 'web', '2026-11-04T11:59:00Z', 'b'),
		('s3', 11, 'estimate_started', 'miniapp', '2026-11-05T11:59:00Z', 'abandoned'),
		('co', 10, 'estimate_checkout_started', 'web', '2026-11-03T12:00:03Z', 'a'),
		('pc', 10, 'estimate_purchase_confirmed', 'web', '2026-11-03T12:00:06Z', 'e'),
		('pr', 10, 'estimate_paid_report_shown', 'web', '2026-11-03T12:00:07Z', 'e'),
		('shown', 10, 'estimate_report_shown', 'web', '2026-11-03T12:00:01Z', 'a'),
		('saved', 10, 'estimate_save_confirmed', 'web', '2026-11-03T12:00:02Z', 'a'),
		('other', 11, 'estimate_report_shown', 'miniapp', '2026-11-04T12:00:01Z', 'b'),
		('r1', 10, 'estimate_reviewed', 'web', '2026-11-03T12:00:00.000000000Z', 'a'),
		('r2', 10, 'estimate_reviewed', 'web', '2026-11-04T12:00:00.000000000Z', 'b'),
		('r3', 11, 'estimate_reviewed', 'miniapp', '2026-11-05T12:00:00.000000000Z', 'c'),
		('r4', 12, 'estimate_reviewed', 'web', '2026-10-01T12:00:00.000000000Z', 'd')`); err != nil {
		t.Fatal(err)
	}
	report := productReport(t, db, now, "all", "all")
	got := report.EstimateReviews
	if got.CheckoutStarts != 1 || got.PurchaseConfirmations != 1 || got.PaidReportsShown != 1 {
		t.Fatalf("checkout sessions = %+v", got)
	}
	if got.Started != 3 || got.Checked != 2 || got.ReportsShown != 1 || got.SavesConfirmed != 1 {
		t.Fatalf("estimate funnel = %+v", got)
	}
	if got.Reviews != 3 || got.Reviewers != 2 || got.RepeatReviewers != 1 {
		t.Fatalf("estimate reviews = %+v", got)
	}
	assertAnalyticsRate(t, got.RepeatRate, 50)
	web := productReport(t, db, now, "web", "all")
	if web.EstimateReviews.Reviews != 2 || web.EstimateReviews.Reviewers != 1 || web.EstimateReviews.RepeatReviewers != 1 {
		t.Fatalf("web reviews = %+v", web.EstimateReviews)
	}
	assertAnalyticsRate(t, web.EstimateReviews.RepeatRate, 100)
	mini := productReport(t, db, now, "miniapp", "all")
	if mini.EstimateReviews.Started != 1 || mini.EstimateReviews.Checked != 0 {
		t.Fatalf("miniapp funnel includes a different draft: %+v", mini.EstimateReviews)
	}
	if mini.EstimateReviews.Reviews != 1 || mini.EstimateReviews.Reviewers != 1 || mini.EstimateReviews.RepeatReviewers != 0 {
		t.Fatalf("miniapp reviews = %+v", mini.EstimateReviews)
	}
	assertAnalyticsRate(t, mini.EstimateReviews.RepeatRate, 0)
}

func TestFiveMinuteActivation(t *testing.T) {
	t.Parallel()
	db, now := productReportFixture(t)
	if _, err := db.DB.ExecContext(t.Context(), `
		INSERT INTO product_analytics_events(user_id, kind, source, occurred_at, event_key) VALUES
		(11, 'useful', 'web', '2026-11-01T10:05:00Z', 'exact'),
		(12, 'useful', 'web', '2026-11-05T10:05:01Z', 'late'),
		(13, 'useful', 'telegram', '2026-11-11T00:03:00Z', 'midnight');
		UPDATE users SET created_at='2026-11-10T23:59:00Z' WHERE id=13`); err != nil {
		t.Fatal(err)
	}
	all := productReport(t, db, now, "all", "all").EarlyActivation
	if all.EligibleUsers != 3 || all.ActivatedUsers != 2 {
		t.Fatalf("five-minute activation = %+v", all)
	}
	assertAnalyticsRate(t, all.Rate, 200.0/3)
	web := productReport(t, db, now, "web", "new").EarlyActivation
	if web.EligibleUsers != 2 || web.ActivatedUsers != 1 {
		t.Fatalf("web activation = %+v", web)
	}
	if older := productReport(t, db, now, "all", "returning").EarlyActivation; older.Rate != nil {
		t.Fatal("returning users counted as new registrations")
	}
	incomplete := productReport(t, db, time.Date(2026, 11, 11, 0, 3, 30, 0, time.UTC), "all", "new").EarlyActivation
	if incomplete.EligibleUsers != 2 || incomplete.ActivatedUsers != 1 {
		t.Fatalf("unfinished interval counted = %+v", incomplete)
	}
}

func TestUsefulRetentionLongIntervals(t *testing.T) {
	t.Parallel()
	db, now := productReportFixture(t)
	if _, err := db.DB.ExecContext(t.Context(), `
		INSERT INTO product_analytics_events(user_id, kind, source, occurred_at, event_key) VALUES
		(12, 'useful', 'web', '2026-11-05T12:00:00Z', 'start'),
		(12, 'useful', 'web', '2027-02-03T12:00:00Z', 'day90')`); err != nil {
		t.Fatal(err)
	}
	if windows := productReport(t, db, now, "all", "all").UsefulRetention; len(windows) != 4 || windows[1].Rate != nil || windows[3].Rate != nil {
		t.Fatalf("unfinished windows = %+v", windows)
	}
	windows := productReport(t, db, now.AddDate(0, 4, 0), "all", "new").UsefulRetention
	if windows[1].Day != 14 || windows[1].EligibleUsers != 2 || windows[1].ReturnedUsers != 1 || windows[3].Day != 90 || windows[3].EligibleUsers != 2 || windows[3].ReturnedUsers != 2 {
		t.Fatalf("long intervals = %+v", windows)
	}
	for _, window := range productReport(t, db, now, "mcp", "all").UsefulRetention {
		if window.Rate != nil || window.EligibleUsers != 0 {
			t.Fatalf("empty group = %+v", window)
		}
	}
}
