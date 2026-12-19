package httpapi_test

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/reminders"
)

// Opt in because this generates sustained load. Compare modes on the same host,
// without making CI depend on wall clock thresholds.
func TestGarageGrowth(t *testing.T) {
	t.Parallel()
	if os.Getenv("CHECKIN_GROWTH") != "1" {
		t.Skip("set CHECKIN_GROWTH=1")
	}
	for _, n := range []int{100, 1000, 10000} {
		for _, split := range []bool{false, true} {
			t.Run(fmt.Sprintf("rows=%d/split=%t", n, split), func(t *testing.T) {
				runGarageGrowth(t, n, split, false)
			})
		}
	}
	for _, split := range []bool{false, true} {
		t.Run(fmt.Sprintf("mixed/split=%t", split), func(t *testing.T) { runGarageGrowth(t, 10000, split, true) })
	}
}

func runGarageGrowth(t *testing.T, n int, split, mixed bool) {
	g := openGarage(t, t.TempDir(), devConfig(), "")
	// The test fixture normally disables disk synchronization.
	if _, err := g.db.DB.Exec("PRAGMA synchronous=FULL; PRAGMA temp_store=DEFAULT"); err != nil {
		t.Fatal(err)
	}
	if split {
		if err := g.db.EnableSummaryReaders(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	now := time.Now()
	var importer *http.Cookie
	var scheduler *reminders.Service
	if mixed {
		// The CSV helpers address car 1. Keep imports independent of both measured users.
		importer = devLogin(t, g.handler)
		var err error
		scheduler, err = reminders.New(g.db, &testReminderSender{}, "", func() time.Time { return now })
		if err != nil {
			t.Fatal(err)
		}
	}
	a, b := loginAs(t, g.handler, 303), loginAs(t, g.handler, 404)
	carA, carB := listCars(t, g.handler, a)[0].ID, listCars(t, g.handler, b)[0].ID
	today := now.Format(time.DateOnly)
	if _, err := g.db.DB.Exec(`WITH RECURSIVE x(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM x WHERE i+1<?)
		INSERT INTO expenses(car_id,entry_date,category,amount_kopecks,created_at,updated_at)
		SELECT ?,date(?,'-'||(i%1095)||' days'),'parking',10000,datetime('now'),datetime('now') FROM x`, n, carA, today); err != nil {
		t.Fatal(err)
	}
	summary := fmt.Sprintf("%s/%d/summary?month=%s", carsPath, carA, today[:7])
	car := fmt.Sprintf("%s/%d", carsPath, carB)
	body := fmt.Sprintf(`{"date":%q,"category":"parking","amountKopecks":10000}`, today)
	before := g.db.DB.Stats()
	var reads, writes, summaries []time.Duration
	var imports, checks []time.Duration
	for round := range 100 {
		var raw string
		var choice domain.CSVConfirmation
		if mixed {
			var csv strings.Builder
			csv.WriteString("date,category,amount_rub,comment\n")
			for i := range 10 {
				fmt.Fprintf(&csv, "%s,wash,%d,batch-%d\n", today, 100+round*10+i, round)
			}
			raw = csv.String()
			preview := previewCSV(t, g.handler, importer, raw)
			if preview.Ready != 10 {
				t.Fatalf("preview ready=%d", preview.Ready)
			}
			choice = domain.CSVConfirmation{Token: preview.Token, Decisions: map[int]string{}}
			if _, err := g.db.DB.Exec(`INSERT INTO scheduled_reminders(car_id,title,remind_on,created_at) VALUES (?, 'ТО', ?, datetime('now'))`, carA, today); err != nil {
				t.Fatal(err)
			}
		}
		var wg sync.WaitGroup
		var result, read *httptest.ResponseRecorder
		wg.Go(func() {
			start := time.Now()
			result = request(g.handler, "GET", summary, "", a)
			summaries = append(summaries, time.Since(start))
		})
		// Let the summary start before the other user reads and writes concurrently.
		time.Sleep(time.Millisecond)
		wg.Go(func() {
			start := time.Now()
			read = request(g.handler, "GET", car, "", b)
			reads = append(reads, time.Since(start))
		})
		var write, imported *httptest.ResponseRecorder
		wg.Go(func() {
			start := time.Now()
			write = request(g.handler, "POST", car+"/expenses", body, b, "Idempotency-Key", fmt.Sprintf("growth-%d", round))
			writes = append(writes, time.Since(start))
		})
		var check domain.ReminderCheckResult
		var checkErr error
		if mixed {
			wg.Go(func() {
				start := time.Now()
				check, checkErr = scheduler.CheckAll(t.Context())
				checks = append(checks, time.Since(start))
			})
			start := time.Now()
			imported = confirmCSV(t, g.handler, importer, raw, choice)
			imports = append(imports, time.Since(start))
		}
		wg.Wait()
		requireStatus(t, result, 200)
		requireStatus(t, read, 200)
		requireStatus(t, write, 201)
		if mixed {
			if checkErr != nil || check.Sent != 1 {
				t.Fatalf("reminder check %+v: %v", check, checkErr)
			}
			report := response[domain.CSVReport](t, imported, 200)
			if report.Imported != 10 || report.Replayed {
				t.Fatalf("import %+v", report)
			}
		}
	}
	if mixed {
		t.Logf("CSV commit p95=%v reminder pass p95=%v", growthP95(imports), growthP95(checks))
	}
	t.Logf("summary p95=%v", growthP95(summaries))
	after := g.db.DB.Stats()
	t.Logf("car p95=%v create p95=%v writer waits=%d duration=%v", growthP95(reads), growthP95(writes), after.WaitCount-before.WaitCount, after.WaitDuration-before.WaitDuration)
}

func growthP95(v []time.Duration) time.Duration {
	slices.Sort(v)
	return v[(95*len(v)-1)/100]
}
