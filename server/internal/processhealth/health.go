// Package processhealth bridges watchdog snapshots between the single-owner
// bot and worker processes and the HTTP process sharing their database.
package processhealth

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"log/slog"
	"sync/atomic"
	"time"

	"checkin/server/internal/ops"
	"checkin/server/internal/reminders"
)

const (
	interval = 10 * time.Second
	expiry   = 4 * interval
)

type Publisher interface {
	PublishProcessHealth(context.Context, string, string) error
}

type Reader interface {
	ProcessHealth(context.Context, string) (string, error)
}

type Snapshot struct {
	At        time.Time
	Poller    ops.PollerHealth
	Reminders reminders.RuntimeHealth
	Workers   []ops.WorkerStatus
}

func Publish(ctx context.Context, db Publisher, role, version string, capture func() Snapshot) {
	instanceID := rand.Text()
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		state := capture()
		for i := range state.Workers {
			state.Workers[i].InstanceID = instanceID
			state.Workers[i].Version = version
		}
		state.At = time.Now().UTC()
		if ctx.Err() != nil {
			// Role locks are held until all goroutines exit.
			state = Snapshot{}
		}
		data, err := json.Marshal(state)
		if err == nil {
			write, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
			err = db.PublishProcessHealth(write, role, string(data))
			cancel()
		}
		if err != nil {
			slog.Warn("cannot publish process health", "role", role, "error", err)
		}
		if state.At.IsZero() {
			return
		}
		select {
		case <-ctx.Done():
		case <-ticker.C:
		}
	}
}

// Remote keeps checkout and metrics reads off the request's database path.
// Expiry is evaluated on every read, including when the refresh loop stalls.
type Remote struct {
	db     Reader
	bot    atomic.Pointer[Snapshot]
	worker atomic.Pointer[Snapshot]
}

func New(db Reader) *Remote { return &Remote{db: db} }

func (r *Remote) Run(ctx context.Context) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		r.Refresh(ctx)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (r *Remote) Refresh(ctx context.Context) {
	r.bot.Store(r.load(ctx, "bot"))
	r.worker.Store(r.load(ctx, "worker"))
}

func (r *Remote) load(ctx context.Context, role string) *Snapshot {
	read, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	raw, err := r.db.ProcessHealth(read, role)
	var state Snapshot
	if err != nil || json.Unmarshal([]byte(raw), &state) != nil {
		return nil
	}
	return &state
}

func (s *Snapshot) fresh(now time.Time) bool {
	return s != nil && !s.At.After(now) && now.Sub(s.At) < expiry
}

// Snapshot supplies the polling state to the existing checkout gate.
// Enabled means polling is required even before the first report arrives.
func (r *Remote) Snapshot() ops.PollerHealth {
	if state := r.bot.Load(); state.fresh(time.Now()) && state.Poller.Enabled {
		return state.Poller
	}
	return ops.PollerHealth{Enabled: true, Stale: true}
}

func (s *Snapshot) status(name string, now time.Time) ops.WorkerStatus {
	if s.fresh(now) {
		for _, w := range s.Workers {
			if w.Name == name {
				if beat, err := time.Parse(time.RFC3339, w.LastBeatAt); err == nil {
					w.LastBeatUnix = beat.Unix()
					w.BeatAgeSeconds = max(0, now.Unix()-beat.Unix())
				}
				return w
			}
		}
	}
	return ops.WorkerStatus{Name: name, Enabled: true, Status: "stale"}
}

func (r *Remote) Health() (reminders.RuntimeHealth, ops.PollerHealth, []ops.WorkerStatus) {
	now := time.Now()
	worker := r.worker.Load()
	loop := worker.status("reminder_loop", now)
	rem := reminders.RuntimeHealth{Enabled: true, Stale: true}
	if worker.fresh(now) {
		rem = worker.Reminders
		// The first report can race the loop's startup. The watchdog
		// already knows whether this role was configured to run it.
		if loop.Enabled && !rem.Enabled {
			rem.Enabled = true
			rem.Stale = true
			loop.Status = "stale"
		}
	}
	return rem, r.Snapshot(), []ops.WorkerStatus{
		loop,
		r.bot.Load().status("telegram_poller", now),
	}
}
