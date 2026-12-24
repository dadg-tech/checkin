package store

import (
	"errors"
	"math"
	"testing"

	"checkin/server/internal/domain"
)

func TestExpenseLinkCarBoundaryAndHardDelete(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car, other := provisionTestCar(t, db, 501), provisionTestCar(t, db, 502)
	ctx := WithActor(t.Context(), car.scope.UserID)
	base := domain.Expense{Category: domain.Wash, Amount: 900, Date: "2024-04-10", Source: domain.Manual}
	target, _, err := car.CreateExpenseWithTemplate(ctx, base, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	base.Links = []domain.ExpenseLink{{Type: "related", TargetType: "expense", TargetID: target.ID}}
	var validation *domain.ValidationError
	if _, _, err := other.CreateExpenseWithTemplate(WithActor(t.Context(), other.scope.UserID), base, "", nil); !errors.As(err, &validation) || validation.Field != "links" {
		t.Fatalf("foreign link = %v", err)
	}
	parent, _, err := car.CreateExpenseWithTemplate(ctx, base, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := car.DeleteExpenseWithAttachments(ctx, target.ID); err != nil {
		t.Fatal(err)
	}
	got, err := car.UpdateExpense(ctx, parent.ID, func(e *domain.Expense) error { e.Comment = "После удаления"; return nil })
	if err != nil || len(got.Links) != 0 {
		t.Fatalf("surviving expense = %+v, %v", got, err)
	}
}

func TestEditRefundCountsOnlyOtherRefunds(t *testing.T) {
	t.Parallel()
	car := provisionTestCar(t, openStoreForCarTest(t), 504)
	ctx := WithActor(t.Context(), car.scope.UserID)
	e := domain.Expense{Category: domain.Wash, Amount: 1000, Date: "2024-04-10", Source: domain.Manual}
	create := func() int64 {
		t.Helper()
		saved, _, err := car.CreateExpenseWithTemplate(ctx, e, "", nil)
		if err != nil {
			t.Fatal(err)
		}
		return saved.ID
	}
	original := create()
	e.RefundOfExpenseID, e.RefundReason, e.Amount = &original, "Возврат", 300
	first := create()
	create()
	edit := func(id int64, amount domain.Kopecks) error {
		_, err := car.UpdateExpenseChecked(ctx, id, nil, func(item *domain.Expense) error {
			item.Amount = amount
			return nil
		})
		return err
	}
	if err := edit(first, 700); err != nil {
		t.Fatal(err)
	}
	for id, amount := range map[int64]domain.Kopecks{first: 701, original: 999} {
		var validation *domain.ValidationError
		if err := edit(id, amount); !errors.As(err, &validation) || validation.Field != "amountKopecks" {
			t.Fatalf("edit %d: %v", id, err)
		}
		if got, err := car.ExpenseByID(ctx, id); err != nil || got.Amount == amount {
			t.Fatalf("rejected edit %d: %+v, %v", id, got, err)
		}
	}
}

func TestRefundCannotOverflowRemainingBalance(t *testing.T) {
	t.Parallel()
	car := provisionTestCar(t, openStoreForCarTest(t), 503)
	ctx := WithActor(t.Context(), car.scope.UserID)
	e := domain.Expense{Category: domain.Wash, Amount: math.MaxInt64, Date: "2024-04-10", Source: domain.Manual}
	target, _, err := car.CreateExpenseWithTemplate(ctx, e, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	e.Amount = math.MaxInt64/2 + 1
	e.RefundOfExpenseID = &target.ID
	e.RefundReason = "Частичный возврат"
	if _, _, err = car.CreateExpenseWithTemplate(ctx, e, "", nil); err != nil {
		t.Fatal(err)
	}
	var validation *domain.ValidationError
	if _, _, err = car.CreateExpenseWithTemplate(ctx, e, "", nil); !errors.As(err, &validation) || validation.Field != "amountKopecks" {
		t.Fatalf("over-refund = %v", err)
	}
}

func TestFamilyEditorCannotRemoveAnotherAuthorsIncomingLinks(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	owner := provisionTestCar(t, db, 505)
	scope := owner.scope
	scope.Role, scope.ActorID = string(domain.RoleEditor), provisionTestCar(t, db, 506).scope.UserID
	editor := grantTestEditor(t, db, scope)
	own, ctx := WithActor(t.Context(), scope.UserID), WithActor(t.Context(), scope.ActorID)
	for _, kind := range []string{"expense", "attachment", "document"} {
		t.Run(kind, func(t *testing.T) {
			base := domain.Expense{Date: "2025-09-01", Category: domain.Wash, Amount: 900, Source: domain.Manual}
			target, _, err := editor.CreateExpenseWithTemplate(ctx, base, "", nil)
			if err != nil {
				t.Fatal(err)
			}
			id := target.ID
			remove := func() error { _, err := editor.DeleteExpenseWithAttachments(ctx, target.ID); return err }
			switch kind {
			case "attachment":
				a, err := editor.CreateAttachment(ctx, domain.Attachment{ExpenseID: &target.ID, FilePath: "receipt.jpg", ContentType: "image/jpeg", SizeBytes: 100})
				if err != nil {
					t.Fatal(err)
				}
				id = a.ID
			case "document":
				log, _, err := editor.CreateServiceLog(ctx, domain.CreateServiceLogInput{Kind: domain.LogDocument, Title: "Полис", WorkInput: domain.WorkInput{DoneDate: base.Date}}, "document")
				if err != nil {
					t.Fatal(err)
				}
				id = log.Log.ID
				remove = func() error { _, err := editor.DeleteServiceLogWithAttachments(ctx, id); return err }
			}
			base.Links = []domain.ExpenseLink{{Type: "related", TargetType: kind, TargetID: id}}
			linked, _, err := owner.CreateExpenseWithTemplate(own, base, "", nil)
			if err != nil {
				t.Fatal(err)
			}
			if kind == "attachment" {
				if _, err := editor.DeleteAttachment(ctx, id); !errors.Is(err, ErrRecordForbidden) {
					t.Fatalf("attachment deletion = %v", err)
				}
			}
			if err := remove(); !errors.Is(err, ErrRecordForbidden) {
				t.Fatalf("target deletion = %v", err)
			}
			if got, err := owner.ExpenseByID(own, linked.ID); err != nil || len(got.Links) != 1 {
				t.Fatalf("owner link lost: %+v %v", got, err)
			}
			if _, err := owner.DeleteExpenseWithAttachments(own, linked.ID); err != nil {
				t.Fatal(err)
			}
			if err := remove(); err != nil {
				t.Fatalf("unlinked target: %v", err)
			}
		})
	}
}

func TestCSVExactMatchIncludesItemsAndUnorderedLinks(t *testing.T) {
	t.Parallel()
	car := openMigratedStore(t)
	ctx := t.Context()
	item := domain.ExpenseLineItem{Kind: "part", Name: "Фильтр", Quantity: 1, AmountKopecks: 500}
	a := domain.ExpenseLink{Type: "related", TargetType: "external", TargetID: 1}
	b := domain.ExpenseLink{Type: "related", TargetType: "external", TargetID: 2}
	e := domain.Expense{Date: "2025-05-04", Category: domain.Service, Source: domain.Manual, Amount: 500, LineItems: []domain.ExpenseLineItem{item}, Links: []domain.ExpenseLink{a, b}}
	if _, _, err := car.CreateExpenseWithTemplate(ctx, e, "", nil); err != nil {
		t.Fatal(err)
	}
	e.Links = []domain.ExpenseLink{b, a}
	otherItem := e
	item.Name = "Прокладка"
	otherItem.LineItems = []domain.ExpenseLineItem{item}
	otherLink := e
	otherLink.Links = []domain.ExpenseLink{a}
	file := domain.CSVFile{Rows: []domain.CSVRecord{{Row: 1, Expense: e}, {Row: 2, Expense: otherItem}, {Row: 3, Expense: otherLink}, {Row: 4, Expense: otherItem}}}
	preview, err := car.PreviewCSV(ctx, file)
	if err != nil {
		t.Fatal(err)
	}
	for i, want := range []string{"duplicate", "possible", "possible", "duplicate"} {
		if got := preview.Rows[i].Status; got != want {
			t.Fatalf("row %d = %s want %s", i+1, got, want)
		}
	}
}
