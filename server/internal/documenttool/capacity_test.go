package documenttool

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestQueueRunsWaiterAndRejectsOverflow(t *testing.T) {
	t.Parallel()
	busy := errors.New("busy")
	q := NewQueue(1, 1, time.Second)
	entered := make(chan struct{})
	q.OnWaiting = func() { close(entered) }

	release := make(chan struct{})
	started := make(chan func(), 1)
	go func() {
		rel, err := q.Acquire(context.Background(), busy)
		if err != nil {
			t.Errorf("first Acquire: %v", err)
			started <- func() {}
			return
		}
		started <- rel
		<-release
		rel()
	}()
	rel := <-started
	if rel == nil {
		t.Fatal("first caller did not hold the slot")
	}

	second := make(chan error, 1)
	go func() {
		got, err := q.Acquire(context.Background(), busy)
		if err == nil {
			got()
		}
		second <- err
	}()
	select {
	case <-entered:
	case <-time.After(2 * time.Second):
		t.Fatal("second caller did not join the queue")
	}
	if _, err := q.Acquire(context.Background(), busy); !errors.Is(err, busy) {
		t.Fatalf("overflow Acquire error = %v, want busy", err)
	}
	close(release)
	if err := <-second; err != nil {
		t.Fatalf("queued Acquire error = %v", err)
	}
	again, err := q.Acquire(context.Background(), busy)
	if err != nil {
		t.Fatalf("Acquire after release: %v", err)
	}
	again()
}

func TestQueueBusyWhenWaitExpires(t *testing.T) {
	t.Parallel()
	busy := errors.New("busy")
	q := NewQueue(1, 1, 20*time.Millisecond)
	rel, err := q.Acquire(context.Background(), busy)
	if err != nil {
		t.Fatal(err)
	}
	defer rel()
	started := time.Now()
	_, err = q.Acquire(context.Background(), busy)
	if !errors.Is(err, busy) {
		t.Fatalf("Acquire error = %v, want busy", err)
	}
	if time.Since(started) > time.Second {
		t.Fatalf("wait lasted %s", time.Since(started))
	}
}

func TestQueueStopsWaitingWhenContextEnds(t *testing.T) {
	t.Parallel()
	busy := errors.New("busy")
	q := NewQueue(1, 1, time.Minute)
	rel, err := q.Acquire(context.Background(), busy)
	if err != nil {
		t.Fatal(err)
	}
	defer rel()
	ctx, cancel := context.WithCancel(context.Background())
	q.OnWaiting = func() { cancel() }
	_, err = q.Acquire(ctx, busy)
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("Acquire error = %v, want context.Canceled", err)
	}
}

func TestConfigureConcurrencyQueuesOneDocument(t *testing.T) {
	previous := gate
	t.Cleanup(func() { gate = previous })
	ConfigureConcurrency(1)
	busy := errors.New("busy")
	rel, err := Acquire(context.Background(), busy)
	if err != nil {
		t.Fatal(err)
	}
	held := true
	t.Cleanup(func() {
		if held {
			rel()
		}
	})
	entered := make(chan struct{})
	gate.OnWaiting = func() { close(entered) }
	done := make(chan error, 1)
	go func() {
		got, err := Acquire(context.Background(), busy)
		if err == nil {
			got()
		}
		done <- err
	}()
	select {
	case <-entered:
	case <-time.After(2 * time.Second):
		t.Fatal("document did not queue")
	}
	if _, err := Acquire(context.Background(), busy); !errors.Is(err, busy) {
		t.Fatalf("overflow Acquire error = %v, want busy", err)
	}
	held = false
	rel()
	if err := <-done; err != nil {
		t.Fatalf("queued Acquire error = %v", err)
	}
}
