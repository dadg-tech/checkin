package reminders

import (
	"bufio"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"checkin/server/internal/storetest"
)

func processClock() time.Time {
	return time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
}

// The child announces a precise boundary, then waits for the parent to
// inspect or change the shared database before it continues.
func processBarrier(event string) {
	fmt.Println(event)
	if _, err := io.ReadFull(os.Stdin, make([]byte, 1)); err != nil {
		panic(err)
	}
}

type processSender struct {
	mode  string
	sends int
}

func (s *processSender) SendReminder(context.Context, int64, string, string) (int64, error) {
	s.sends++
	processBarrier("sent")
	switch s.mode {
	case "crash":
		os.Exit(42) // Fake transport accepted the message, no ack or lease cleanup.
	case "uncertain":
		return 0, io.ErrUnexpectedEOF
	}
	return 123, nil
}

type pausedPrepare struct{ CarPort }

func (p pausedPrepare) PrepareReminderBatch(ctx context.Context, lease string, car domain.Car, channel domain.NotificationChannel, chatID int64, now time.Time, intents []store.ReminderIntent) ([]*store.ReminderAttempt, error) {
	processBarrier("before claim")
	return p.CarPort.PrepareReminderBatch(ctx, lease, car, channel, chatID, now, intents)
}

func TestDeliveryProcessHelper(t *testing.T) {
	path := os.Getenv("CHECKIN_REMINDER_PROCESS_DB")
	if path == "" {
		t.Skip("subprocess only")
	}
	db, err := store.Open(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	scopes, err := db.ActiveCarScopes(t.Context())
	if err != nil || len(scopes) != 1 {
		t.Fatalf("scopes %v: %v", scopes, err)
	}
	sender := &processSender{mode: os.Getenv("CHECKIN_REMINDER_PROCESS_MODE")}
	service, err := New(db, sender, "", processClock)
	if err != nil {
		t.Fatal(err)
	}
	if sender.mode == "scheduled" {
		got, err := service.CheckDue(t.Context(), Hours{end: 24})
		if err != nil || got.Sent != 1 || sender.sends != 1 {
			t.Fatalf("worker: %+v, sends %d, %v", got, sender.sends, err)
		}
		return
	}
	if sender.mode == "stale" {
		service.forCar = func(scope domain.CarScope) CarPort { return pausedPrepare{db.ForCar(scope)} }
	}
	got, err := service.CheckAndSend(t.Context(), scopes[0])
	switch sender.mode {
	case "stale":
		if !errors.Is(err, sql.ErrNoRows) || sender.sends != 0 {
			t.Fatalf("stale claim: %+v, sends %d, %v", got, sender.sends, err)
		}
	case "uncertain":
		if !errors.Is(err, io.ErrUnexpectedEOF) || sender.sends != 1 || got.Sent != 0 {
			t.Fatalf("ambiguous response: %+v, sends %d, %v", got, sender.sends, err)
		}
	default:
		t.Fatalf("unexpected return: %+v, %v", got, err)
	}
}

func startDeliveryProcess(t *testing.T, path, mode, event string) func() {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	t.Cleanup(cancel)
	cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestDeliveryProcessHelper$")
	cmd.Env = append(os.Environ(), "CHECKIN_REMINDER_PROCESS_DB="+path, "CHECKIN_REMINDER_PROCESS_MODE="+mode)
	cmd.Stderr = os.Stderr
	input, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	output, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if cmd.ProcessState == nil {
			cancel()
			_ = cmd.Wait()
		}
	})
	reader := bufio.NewReader(output)
	line, err := reader.ReadString('\n')
	if err != nil || line != event+"\n" {
		t.Fatalf("waiting for %q: %q, %v", event, line, err)
	}
	return func() {
		t.Helper()
		if _, err := input.Write([]byte{1}); err != nil {
			t.Fatal(err)
		}
		input.Close()
		rest, err := io.ReadAll(reader)
		if err != nil {
			t.Fatal(err)
		}
		err = cmd.Wait()
		if mode == "crash" && cmd.ProcessState.ExitCode() == 42 {
			return
		}
		if mode == "crash" || err != nil {
			t.Fatalf("%s subprocess: %v\n%s", mode, err, rest)
		}
	}
}

func TestDeliveryAcrossProcesses(t *testing.T) {
	for _, mode := range []string{"scheduled", "crash", "uncertain", "stale"} {
		t.Run(mode, func(t *testing.T) {
			ctx := t.Context()
			path := filepath.Join(t.TempDir(), "shared.sqlite")
			db := storetest.OpenSQLite(t, path)
			scope, car := activeCar(t, db, 1234)
			due := "2026-12-01"
			if _, err := car.CreateMaintenance(ctx, domain.MaintenanceItem{Kind: domain.MaintenanceDocument, Title: "ОСАГО", DueDate: &due}, due); err != nil {
				t.Fatal(err)
			}
			sender := &fakeSender{}
			api, err := New(db, sender, "", processClock)
			if err != nil {
				t.Fatal(err)
			}
			assertState := func(want string, deliveries int) {
				t.Helper()
				var state string
				var count int
				err := db.DB.QueryRowContext(ctx, `SELECT state,(SELECT count(*) FROM reminder_deliveries) FROM reminder_outbox WHERE car_id=?`, scope.CarID).Scan(&state, &count)
				if err != nil || state != want || count != deliveries {
					t.Fatalf("state=%q deliveries=%d, want %q/%d: %v", state, count, want, deliveries, err)
				}
			}
			expire := func() {
				t.Helper()
				if _, err := db.DB.ExecContext(ctx, "UPDATE reminder_checks SET lease_until=0 WHERE car_id=?", scope.CarID); err != nil {
					t.Fatal(err)
				}
			}
			check := func(want domain.ReminderCheckResult) {
				t.Helper()
				got, err := api.CheckAndSend(ctx, scope)
				if err != nil || got != want || len(sender.sends) != want.Sent {
					t.Fatalf("manual check: %+v, sends %d, want %+v: %v", got, len(sender.sends), want, err)
				}
			}
			if mode == "stale" {
				resume := startDeliveryProcess(t, path, mode, "before claim")
				expire()
				if _, ok, err := car.BeginReminderCheck(ctx, "replacement"); err != nil || !ok {
					t.Fatalf("replacement lease: %t, %v", ok, err)
				}
				resume()
				// The old owner's deferred cleanup must leave the replacement in charge.
				check(domain.ReminderCheckResult{})
				if err := car.EndReminderCheck(ctx, "replacement"); err != nil {
					t.Fatal(err)
				}
				check(domain.ReminderCheckResult{Checked: 1, Sent: 1})
				assertState("sent", 1)
				return
			}
			resume := startDeliveryProcess(t, path, mode, "sent")
			assertState("sending", 0)
			if mode == "scheduled" {
				check(domain.ReminderCheckResult{})
				assertState("sending", 0)
				resume()
				assertState("sent", 1)
				check(domain.ReminderCheckResult{Checked: 1, Skipped: 1})
				return
			}
			resume()
			if mode == "crash" {
				assertState("sending", 0)
				check(domain.ReminderCheckResult{})
				expire()
			} else {
				assertState("uncertain", 0)
			}
			for range 2 {
				check(domain.ReminderCheckResult{Checked: 1, Skipped: 1})
				assertState("uncertain", 0)
			}
		})
	}
}
