package main

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"checkin/server/internal/ops"
)

func TestSupervisedWorkerRecoversAndRestarts(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	wd := ops.NewWatchdog(ops.WatchdogConfig{})
	var runs atomic.Int32
	var done sync.Once
	finished := make(chan struct{})
	var workers sync.WaitGroup
	startSupervisedWorker(ctx, &workers, wd, nil, workerSpec{
		Name: "panic_once", Critical: true, WarnAfter: time.Hour, FatalAfter: 2 * time.Hour,
		Run: func(context.Context) {
			if runs.Add(1) == 1 {
				panic("boom")
			}
			done.Do(func() { close(finished) })
			cancel()
		},
	})
	select {
	case <-finished:
	case <-time.After(5 * time.Second):
		t.Fatal("worker did not restart after panic")
	}
	cancel()
	workers.Wait()
	if runs.Load() != 2 {
		t.Fatalf("runs = %d, want 2", runs.Load())
	}
	restarts := 0
	for _, status := range wd.Snapshot() {
		if status.Name == "panic_once" {
			restarts = status.Restarts
		}
	}
	if restarts != 1 {
		t.Fatalf("restarts = %d, want 1", restarts)
	}
}
