package domain

import "testing"

func TestExpensePatchOmissionAndRemoval(t *testing.T) {
	t.Parallel()
	e := NewExpense("2026-02")
	e.ID, e.Category, e.Amount, e.CreatedBy = 17, Fuel, 100, &RecordAuthor{}
	author := e.CreatedBy
	e.LitersML, e.OdometerKm, e.MissedPrevious = new(int64(1500)), new(int64(500)), true
	items := []ExpenseLineItem{{Name: " oil ", AmountKopecks: 100}}
	p := ExpensePatch{LineItems: ExpenseField[[]ExpenseLineItem]{Set: true, Value: &items}, TankStatus: new(TankUnknown)}
	if err := p.Apply(&e); err != nil {
		t.Fatal(err)
	}
	if e.Date != "2026-02-01" || e.DatePrecision != DateMonth || e.IsFullTank || !e.MissedPrevious ||
		e.LitersML == nil || *e.LitersML != 1500 || e.LineItems[0].Name != "oil" || items[0].Name != " oil " {
		t.Fatalf("unexpected patch result: %+v, input %+v", e, items)
	}
	p = ExpensePatch{Category: new(Wash)}
	copy := e
	if err := p.Apply(&copy); err == nil {
		t.Fatal("omitting liters must not silently remove volume")
	}
	p.LitersML.Set, p.LineItems.Set = true, true
	if err := p.Apply(&e); err != nil {
		t.Fatal(err)
	}
	if e.ID != 17 || e.CreatedBy != author || e.OdometerKm == nil || *e.OdometerKm != 500 ||
		e.LitersML != nil || e.MissedPrevious || !e.IsFullTank || e.TankStatus != TankFull || len(e.LineItems) != 0 {
		t.Fatalf("unexpected removal: %+v", e)
	}
}
