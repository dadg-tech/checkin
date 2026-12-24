package processhealth

import (
	"context"
	"encoding/json"
	"path/filepath"
	"testing"
	"time"

	"checkin/server/internal/ops"
	"checkin/server/internal/reminders"
	"checkin/server/internal/storetest"
)

func TestSplitHealth(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := storetest.Open(t, filepath.Join(t.TempDir(), "health.sqlite"))
	remote := New(db)
	read := func() {
		remote.bot.Store(remote.load(ctx, "bot"))
		remote.worker.Store(remote.load(ctx, "worker"))
	}
	write := func(role string, state Snapshot) {
		t.Helper()
		data, err := json.Marshal(state)
		if err != nil {
			t.Fatal(err)
		}
		if err := db.PublishProcessHealth(ctx, role, string(data)); err != nil {
			t.Fatal(err)
		}
	}
	read()
	if rem, poll, _ := remote.Health(); !rem.Stale || !poll.Stale || !poll.Enabled {
		t.Fatal("missing roles should be stale")
	}
	now := time.Now().UTC()
	beat := now.Format(time.RFC3339)
	bot := Snapshot{
		At:      now,
		Poller:  ops.PollerHealth{Enabled: true, Running: true, LastPollAt: beat},
		Workers: []ops.WorkerStatus{{Name: "telegram_poller", Enabled: true, Status: "ok", LastBeatAt: beat}},
	}
	write("bot", bot)
	write("worker", Snapshot{
		At:        now,
		Reminders: reminders.RuntimeHealth{Enabled: true, Running: true, LastSuccessAt: beat},
		Workers:   []ops.WorkerStatus{{Name: "reminder_loop", Enabled: true, Status: "ok", LastBeatAt: beat}},
	})
	read()
	rem, poll, workers := remote.Health()
	if !rem.Running || rem.LastSuccessAt != beat || !poll.Running || poll.Stale || workers[0].LastBeatUnix != now.Unix() || workers[1].Status != "ok" {
		t.Fatalf("unexpected split health: %+v %+v %+v", rem, poll, workers)
	}
	bot.At = now.Add(-expiry)
	write("bot", bot)
	read()
	if rem, poll, workers := remote.Health(); rem.Stale || poll.Running || !poll.Stale || workers[1].Status != "stale" {
		t.Fatal("expired bot must disable checkout independently of worker")
	}
	stopped, cancel := context.WithCancel(ctx)
	cancel()
	Publish(stopped, db, "worker", func() Snapshot { return Snapshot{} })
	read()
	if rem, _, _ := remote.Health(); !rem.Stale || rem.Running {
		t.Fatal("graceful shutdown left worker running")
	}
}
