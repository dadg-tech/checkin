package documenttool

import (
	"context"
	"time"
)

// DefaultWait is how long one document may block for a busy parser slot.
// The bound matches one local OCR pass, so a receipt sent behind another can
// finish instead of failing at once, and a nested acquire still gives up.
const DefaultWait = 12 * time.Second

// Queue is a concurrency limit plus a bounded line of waiters.
// Waiters already hold their document in memory, so the line stays short.
type Queue struct {
	slots     chan struct{}
	waiters   chan struct{}
	wait      time.Duration
	OnWaiting func() // test hook, called after a caller joins the line
}

// NewQueue limits how many documents run at once and how many may wait.
func NewQueue(concurrency, waiting int, wait time.Duration) *Queue {
	if concurrency < 1 {
		concurrency = 1
	}
	if waiting < 1 {
		waiting = 1
	}
	if wait <= 0 {
		wait = DefaultWait
	}
	return &Queue{
		slots:   make(chan struct{}, concurrency),
		waiters: make(chan struct{}, waiting),
		wait:    wait,
	}
}

// Slots reports how many permits are held. Capacity is the concurrency limit.
func (q *Queue) Slots() (busy, capacity int) {
	if q == nil || q.slots == nil {
		return 0, 0
	}
	return len(q.slots), cap(q.slots)
}

// Acquire waits until a slot is free, the caller's context ends, or the wait
// elapses. A full line returns busy without waiting. The release func returns
// the slot and is nil when Acquire fails.
func (q *Queue) Acquire(ctx context.Context, busy error) (func(), error) {
	if q == nil || q.slots == nil {
		if ctx != nil {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
		}
		return func() {}, nil
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	release, ok, err := q.acquire(ctx, busy)
	if err != nil || ok {
		return release, err
	}
	return nil, busy
}

func (q *Queue) acquire(ctx context.Context, busy error) (func(), bool, error) {
	if release, ok, err := q.try(ctx); ok || err != nil {
		return release, ok, err
	}
	select {
	case q.waiters <- struct{}{}:
	default:
		return nil, false, busy
	}
	defer func() { <-q.waiters }()
	if q.OnWaiting != nil {
		q.OnWaiting()
	}
	timer := time.NewTimer(q.wait)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return nil, false, ctx.Err()
	case <-timer.C:
		return nil, false, busy
	case q.slots <- struct{}{}:
		if err := ctx.Err(); err != nil {
			<-q.slots
			return nil, false, err
		}
		return func() { <-q.slots }, true, nil
	}
}

func (q *Queue) try(ctx context.Context) (func(), bool, error) {
	select {
	case q.slots <- struct{}{}:
		if err := ctx.Err(); err != nil {
			<-q.slots
			return nil, false, err
		}
		return func() { <-q.slots }, true, nil
	default:
		return nil, false, nil
	}
}

// ConfigureConcurrency installs the server-wide budget before starting HTTP
// and Telegram workers. Each parser also keeps a one-deep wait line, so a
// second receipt can wait out the job in front of it without stacking files.
func ConfigureConcurrency(limit int) {
	if limit < 1 {
		limit = 1
	}
	gate = NewQueue(limit, limit, DefaultWait)
}

var gate *Queue

// Acquire covers one heavy stage. Never hold a slot across a call to another
// parser (in particular, a rendered PDF page goes through Tesseract).
func Acquire(ctx context.Context, busy error) (func(), error) {
	if gate == nil {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		return func() {}, nil
	}
	return gate.Acquire(ctx, busy)
}
