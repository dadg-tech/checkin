package store

import (
	"errors"
	"testing"
)

func TestReviewOrderRecoveryAndIsolation(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 801)
	other := provisionTestCar(t, db, 802)
	own := WithActor(t.Context(), car.scope.UserID)
	foreign := WithActor(t.Context(), other.scope.UserID)
	estimate, _, err := car.SaveEstimate(own, SaveEstimateInput{Text: "Oil 990"}, "quote")
	if err != nil {
		t.Fatal(err)
	}
	initial, err := car.ReviewOrder(own, estimate.ID)
	if err != nil || initial.EstimateText != "Oil 990" || initial.Key != "" {
		t.Fatalf("initial: %+v %v", initial, err)
	}
	if _, err := other.ReviewOrder(foreign, estimate.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("other car: %v", err)
	}
	if _, err := car.BeginReviewOrder(foreign, estimate.ID, "price", "link", 2, 19900, false); !errors.Is(err, ErrNotFound) {
		t.Fatalf("other actor: %v", err)
	}
	begin := func() ReviewOrder {
		order, err := car.BeginReviewOrder(own, estimate.ID, "price", "link", 2, 19900, false)
		if err != nil || order.Key == "" {
			t.Fatalf("begin: %+v %v", order, err)
		}
		return order
	}
	canceled := begin()
	if err := car.SaveReviewPayment(own, canceled.Key, "old", "canceled"); err != nil {
		t.Fatal(err)
	}
	current := begin()
	if current.Key == canceled.Key || current.Status != "creating" {
		t.Fatalf("canceled retry: %+v", current)
	}
	retry, err := car.BeginReviewOrder(own, estimate.ID, "new-price", "other-link", 3, 22900, false)
	if err != nil || retry != current {
		t.Fatalf("changed order during retry: %+v %v", retry, err)
	}
	if err := car.SaveReviewPayment(foreign, current.Key, "order", "succeeded"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("wrong actor: %v", err)
	}
	if err := car.SaveReviewReport(own, current.Key, `{}`, 1); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unpaid report: %v", err)
	}
	for _, status := range []string{"pending", "succeeded", "pending", "canceled"} {
		if err := car.SaveReviewPayment(own, current.Key, "order", status); err != nil {
			t.Fatal(err)
		}
	}
	if err := car.SaveReviewPayment(own, current.Key, "different", "succeeded"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("swapped payment: %v", err)
	}
	claim, err := car.ClaimReview(own, current.Key)
	if err != nil || claim == 0 {
		t.Fatal("missing paid claim", err)
	}
	if next, err := car.ClaimReview(own, current.Key); err != nil || next != 0 {
		t.Fatal("concurrent generation allowed", err)
	}
	if err := car.ReleaseReview(own, current.Key, claim); err != nil {
		t.Fatal(err)
	}
	claim, err = car.ClaimReview(own, current.Key)
	if err != nil || claim == 0 {
		t.Fatal("failed retry", err)
	}
	for _, report := range []string{`{"v":1}`, `{"v":2}`} {
		if err := car.SaveReviewReport(own, current.Key, report, claim); err != nil {
			t.Fatal(err)
		}
	}
	got := begin()
	if got.Key != current.Key || got.PaymentID != "order" || got.Status != "succeeded" || got.ReportJSON != `{"v":1}` {
		t.Fatalf("lost original paid result: %+v", got)
	}
}
