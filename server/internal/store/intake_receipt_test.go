package store

import (
	"errors"
	"testing"

	"checkin/server/internal/domain"
)

func TestTelegramReceiptAtomicityAndUndoScope(t *testing.T) {
	t.Parallel()
	db, car, ctx := setupIntakeTest(t)
	other := secondIntakeCar(t, db, car)
	km := int64(82000)
	data := domain.IntakeData{
		Source: domain.Photo, Date: "2026-12-10", Amount: 290050, OdometerKm: &km,
		ReceiptItems: []domain.ReceiptItem{
			{Name: "Кофе", Amount: 15000, Personal: true},
			{Name: "АИ-95", Amount: 240050, Category: domain.Fuel},
			{Name: "Омывайка", Amount: 35000, Category: domain.Other},
		},
	}
	if _, err := db.DB.ExecContext(ctx, `
		CREATE TRIGGER fail_second_item BEFORE INSERT ON expenses WHEN NEW.category = 'other'
		BEGIN SELECT RAISE(ABORT, 'second item failed'); END`); err != nil {
		t.Fatal(err)
	}
	if _, err := car.SaveTelegramIntake(ctx, 777, 85, data, nil); err == nil {
		t.Fatal("expected the second insert to fail")
	}
	if expenses, err := car.Expenses(ctx, ""); err != nil || len(expenses) != 0 {
		t.Fatalf("partial save = %+v, err = %v", expenses, err)
	}
	if _, err := db.DB.ExecContext(ctx, "DROP TRIGGER fail_second_item"); err != nil {
		t.Fatal(err)
	}
	saved, err := car.SaveTelegramIntake(ctx, 777, 85, data, nil)
	if err != nil || saved.Expense == nil || saved.Reading == nil || saved.Car.OdometerKm != km {
		t.Fatalf("retry = %+v, err = %v", saved, err)
	}
	otherSaved, err := other.SaveTelegramIntake(ctx, 777, 86, data, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := other.UndoTelegramIntake(ctx, 777, saved.BatchID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-car undo error = %v", err)
	}
	if _, err := db.DB.ExecContext(ctx, `
		UPDATE telegram_intake_batches SET additional_expense_ids = json_array(?)
		WHERE car_id = ? AND id = ?`, otherSaved.Expense.ID, car.scope.CarID, saved.BatchID); err != nil {
		t.Fatal(err)
	}
	if _, err := car.UndoTelegramIntake(ctx, 777, saved.BatchID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected foreign expense to prevent undo, got %v", err)
	}
	for _, garage := range []*CarStore{car, other} {
		if expenses, err := garage.Expenses(ctx, ""); err != nil || len(expenses) != 2 || expenses[0].OdometerKm != nil {
			t.Fatalf("expenses = %+v, err = %v", expenses, err)
		}
	}
}

func TestTelegramUndoProtectsRetrofitExpenses(t *testing.T) {
	t.Parallel()
	_, car, ctx := setupIntakeTest(t)
	ctx = WithActor(ctx, car.scope.UserID)
	saved, err := car.SaveTelegramIntake(ctx, 777, 85, domain.IntakeData{
		Source: domain.Photo, Date: "2026-12-10", Amount: 115000,
		ReceiptItems: []domain.ReceiptItem{
			{Name: "Камера", Amount: 90000, Category: domain.Other},
			{Name: "Монтаж", Amount: 25000, Category: domain.Service},
		},
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	expenses, err := car.Expenses(ctx, "")
	if err != nil || len(expenses) != 2 {
		t.Fatalf("receipt expenses: %+v, %v", expenses, err)
	}
	// Either the main payment or a second receipt line protects the whole batch.
	for _, expense := range expenses {
		project, _, err := car.CreateRetrofitProject(ctx, RetrofitProjectInput{
			Title: "Камера", Status: "planned", Items: []RetrofitItem{}, ExpenseIDs: []int64{expense.ID},
		}, string(expense.Category))
		if err != nil {
			t.Fatal(err)
		}
		if _, err := car.UndoTelegramIntake(ctx, 777, saved.BatchID); !errors.Is(err, ErrTelegramProjectLinked) {
			t.Fatalf("batch undo with linked %s: %v", expense.Comment, err)
		}
		if _, err := car.DeleteTelegramExpense(ctx, 777, expense.ID); !errors.Is(err, ErrTelegramProjectLinked) {
			t.Fatalf("single undo with linked %s: %v", expense.Comment, err)
		}
		if err := car.DeleteRetrofitProject(ctx, project.ID); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := car.UndoTelegramIntake(ctx, 777, saved.BatchID); err != nil {
		t.Fatalf("undo after unlinking: %v", err)
	}
}
