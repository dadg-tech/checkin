package store

import (
	"sync"
	"sync/atomic"
	"testing"

	"checkin/server/internal/domain"
)

func TestAIQuotaConcurrentReservationsAndRefund(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	scope := provisionTestCar(t, db, 123).scope
	ctx := t.Context()
	const month, now, limit = "2026-12", "2026-12-17T12:00:00Z", 3
	bucket := domain.AIQuotaStudio

	var reserved atomic.Int32
	var calls sync.WaitGroup
	for range 12 {
		calls.Go(func() {
			ok, err := db.ReserveAIQuota(ctx, scope.UserID, scope.CarID, bucket, month, limit, now)
			if err != nil {
				t.Error(err)
			}
			if ok {
				reserved.Add(1)
			}
		})
	}
	calls.Wait()
	if got := reserved.Load(); got != limit {
		t.Fatalf("reserved %d calls, want %d", got, limit)
	}

	if err := db.RefundAIQuota(ctx, scope.UserID, scope.CarID, bucket, month, now); err != nil {
		t.Fatal(err)
	}
	state, err := db.AIQuotaStatus(ctx, scope.UserID, scope.CarID, bucket, month, limit)
	if err != nil || state.Used != 2 || state.Remaining != 1 {
		t.Fatalf("refunded quota = %+v, err = %v", state, err)
	}
	ok, err := db.ReserveAIQuota(ctx, scope.UserID, scope.CarID, bucket, month, limit, now)
	if err != nil || !ok {
		t.Fatalf("refunded reservation cannot be reused, err = %v", err)
	}
	state, err = db.AIQuotaStatus(ctx, scope.UserID, scope.CarID, bucket, "2027-01", limit)
	if err != nil || state.Used != 0 || state.Remaining != limit {
		t.Fatalf("next month's quota = %+v, err = %v", state, err)
	}
}
