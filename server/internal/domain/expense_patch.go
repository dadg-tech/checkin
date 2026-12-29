package domain

import "slices"

// NewExpense leaves precision and tank status unset so normalization can infer
// them from a month-only date or the legacy full-tank flag.
func NewExpense(date string) Expense {
	return Expense{Date: date, Source: Manual, IsFullTank: true}
}

// ExpenseField distinguishes omission from explicit removal (Set with nil Value).
type ExpenseField[T any] struct {
	Set   bool
	Value *T
}

// ExpensePatch contains only editable fields. Identity and authorship stay on
// the original record. Adapters translate their own clearing conventions.
type ExpensePatch struct {
	Category              *Category
	Subcategory           *string
	Amount                *Kopecks
	Date                  *string
	TripID                *int64
	DatePrecision         *DatePrecision
	Comment               *string
	Source                *EntrySource
	IsFullTank            *bool
	TankStatus            *TankStatus
	MissedPrevious        *bool
	LitersML              ExpenseField[int64]
	OdometerKm            ExpenseField[int64]
	ExternalTransactionID ExpenseField[string]
	EnergyWh              ExpenseField[int64]
	ChargingType          ExpenseField[ChargingType]
	BatterySoHPct         ExpenseField[float64]
	LineItems             ExpenseField[[]ExpenseLineItem]
	RefundOfExpenseID     ExpenseField[int64]
	RefundReason          ExpenseField[string]
	Links                 ExpenseField[[]ExpenseLink]
}

func applyValue[T any](dst *T, value *T) {
	if value != nil {
		*dst = *value
	}
}

func (f ExpenseField[T]) orZero() T {
	var v T
	applyValue(&v, f.Value)
	return v
}

func (p ExpensePatch) TargetCategory(current Category) Category {
	if p.Category != nil {
		return *p.Category
	}
	return current
}

// Apply preserves omitted volume even on category changes. A caller that
// implicitly clears fuel volume must supply an explicit removal.
func (p ExpensePatch) Apply(e *Expense) error {
	wasFuel := e.Category == Fuel
	e.Category = p.TargetCategory(e.Category)
	applyValue(&e.Subcategory, p.Subcategory)
	applyValue(&e.Amount, p.Amount)
	applyValue(&e.Date, p.Date)
	if p.TripID != nil {
		e.TripID = p.TripID
	}
	applyValue(&e.DatePrecision, p.DatePrecision)
	applyValue(&e.Comment, p.Comment)
	applyValue(&e.Source, p.Source)
	if e.Category == Fuel {
		if err := e.ApplyTankChange(p.IsFullTank, p.TankStatus); err != nil {
			return err
		}
		applyValue(&e.MissedPrevious, p.MissedPrevious)
	} else {
		if wasFuel {
			e.IsFullTank, e.MissedPrevious, e.TankStatus = true, false, TankFull
		}
		applyValue(&e.TankStatus, p.TankStatus)
		if p.MissedPrevious != nil {
			e.MissedPrevious = false
		}
	}
	if p.LitersML.Set {
		e.LitersML = p.LitersML.Value
	}
	if p.OdometerKm.Set {
		e.OdometerKm = p.OdometerKm.Value
	}
	if p.ExternalTransactionID.Set {
		e.ExternalTransactionID = p.ExternalTransactionID.Value
	}
	if p.EnergyWh.Set {
		e.EnergyWh = p.EnergyWh.Value
	}
	if p.ChargingType.Set {
		e.ChargingType = p.ChargingType.Value
	}
	if p.BatterySoHPct.Set {
		e.BatterySoHPct = p.BatterySoHPct.Value
	}
	if p.RefundOfExpenseID.Set {
		e.RefundOfExpenseID = p.RefundOfExpenseID.Value
	}
	if p.RefundReason.Set {
		e.RefundReason = p.RefundReason.orZero()
	}
	// Normalization edits elements in place. Keep both the original and the
	// request intact for comparisons and replay.
	if p.LineItems.Set {
		e.LineItems = p.LineItems.orZero()
	}
	if p.Links.Set {
		e.Links = p.Links.orZero()
	}
	e.LineItems = slices.Clone(e.LineItems)
	e.Links = slices.Clone(e.Links)
	return PrepareExpense(e)
}
