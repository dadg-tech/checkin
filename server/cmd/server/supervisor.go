package main

import (
	"context"
	"log/slog"
	"sync"
	"time"

	"checkin/server/internal/ops"
)

type workerSpec struct {
	Name       string
	Critical   bool
	WarnAfter  time.Duration
	FatalAfter time.Duration
	Run        func(context.Context)
}

func startSupervisedWorker(ctx context.Context, workers *sync.WaitGroup, wd *ops.Watchdog, tracker *ops.ErrorTracker, spec workerSpec) {
	if spec.WarnAfter > 0 || spec.FatalAfter > 0 {
		wd.Register(spec.Name, spec.Critical, spec.WarnAfter, spec.FatalAfter)
	}
	workers.Go(func() {
		superviseWorker(ctx, wd, tracker, spec)
	})
}

func superviseWorker(ctx context.Context, wd *ops.Watchdog, tracker *ops.ErrorTracker, spec workerSpec) {
	name := spec.Name
	backoff := 2 * time.Second
	for ctx.Err() == nil {
		iterCtx, cancel := context.WithCancel(ctx)
		wd.SetCancel(name, cancel)
		panicked := false
		func() {
			defer cancel()
			defer func() {
				if recovered := recover(); recovered != nil {
					panicked = true
					slog.Error("background worker panic recovered", "worker", name)
					if tracker != nil {
						_, _ = tracker.Capture(ctx, ops.ErrorEvent{
							Source: "server_panic", Level: "fatal", Code: "worker_panic", Route: "worker/" + name,
						})
					}
				}
			}()
			spec.Run(iterCtx)
		}()
		if ctx.Err() != nil {
			wd.MarkExited(name, true)
			return
		}
		if !panicked {
			slog.Warn("background worker stopped unexpectedly; restarting", "worker", name, "backoffSeconds", int(backoff.Seconds()))
		}
		wd.MarkExited(name, false)
		timer := time.NewTimer(backoff)
		select {
		case <-ctx.Done():
			timer.Stop()
			wd.MarkExited(name, true)
			return
		case <-timer.C:
		}
		wd.RecordRestart(name)
		backoff = min(backoff*2, 30*time.Second)
	}
}
