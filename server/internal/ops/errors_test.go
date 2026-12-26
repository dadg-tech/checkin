package ops

import (
	"context"
	"testing"

	"checkin/server/internal/store"
)

func TestErrorTrackerNormalizesTypedNilStore(t *testing.T) {
	t.Parallel()
	metrics := NewMetrics(nil)
	tracker := NewErrorTracker((*store.Store)(nil), NewAlerter(AlertConfig{}), metrics, nil)
	if tracker.store != nil {
		t.Fatal("typed-nil store was not normalized to nil")
	}
	if _, err := tracker.Capture(context.Background(), ErrorEvent{Source: "miniapp", Code: "client_error"}); err != nil {
		t.Fatalf("capture with typed-nil store: %v", err)
	}
	if got := metrics.Snapshot(nil).ClientErrors["miniapp"]; got != 1 {
		t.Fatalf("client error metric = %d, want 1", got)
	}
	tracker.RunMaintenance(context.Background())
}

func TestErrorTrackerDeliverySkipsNilStore(t *testing.T) {
	t.Parallel()
	alerter := NewAlerter(AlertConfig{WebhookURL: "https://alerts.example.invalid"})
	if !alerter.Enabled() {
		t.Fatal("test alerter must be enabled")
	}
	tracker := NewErrorTracker((*store.Store)(nil), alerter, NewMetrics(nil), nil)
	tracker.deliverPending(context.Background())
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	tracker.RunDelivery(ctx)
}
