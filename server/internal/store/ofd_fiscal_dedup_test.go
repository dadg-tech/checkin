package store

import (
	"errors"
	"testing"

	"checkin/server/internal/domain"
)

func TestExpenseOFDFiscalKeyDeduplication(t *testing.T) {
	t.Parallel()
	ctx := WithActor(t.Context(), domain.UserID(1))
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 127)
	ctx = WithActor(ctx, car.scope.UserID)
	const key = "9960440300123456:12345:987654321"

	created, inserted, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: "2026-12-10", Category: domain.Other, Amount: 123456, Source: domain.QR,
		OFDFiscalKey: key,
	}, "", nil)
	if err != nil || !inserted {
		t.Fatalf("create = %+v inserted=%v err=%v", created, inserted, err)
	}
	if created.OFDFiscalKey != key {
		t.Fatalf("stored key = %q", created.OFDFiscalKey)
	}
	id, found, err := car.ExpenseIDByOFDFiscalKey(ctx, key)
	if err != nil || !found || id != created.ID {
		t.Fatalf("lookup = %d found=%v err=%v", id, found, err)
	}

	duplicate, again, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: "2026-12-10", Category: domain.Other, Amount: 123456, Source: domain.QR,
		OFDFiscalKey: key,
	}, "", nil)
	if err != nil || again || duplicate.ID != created.ID {
		t.Fatalf("duplicate = %+v again=%v err=%v", duplicate, again, err)
	}
	_, _, err = car.CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: "2026-12-10", Category: domain.Other, Amount: 999900, Source: domain.QR,
		OFDFiscalKey: key,
	}, "", nil)
	var validation *domain.ValidationError
	if !errors.As(err, &validation) || validation.Field != "ofdFiscalKey" {
		t.Fatalf("conflict err = %v", err)
	}

	if _, err := car.DeleteExpenseWithAttachments(ctx, created.ID); err != nil {
		t.Fatal(err)
	}
	recreated, inserted, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: "2026-12-10", Category: domain.Other, Amount: 123456, Source: domain.QR,
		OFDFiscalKey: key,
	}, "", nil)
	if err != nil || !inserted || recreated.ID == created.ID {
		t.Fatalf("recreate = %+v inserted=%v err=%v", recreated, inserted, err)
	}
}
