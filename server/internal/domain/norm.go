package domain

// ExpenseCadence separates spending that belongs in the regular monthly
// run-rate from annual policies and non-recurring payments.
type ExpenseCadence string

const (
	CadenceRecurring ExpenseCadence = "recurring"
	CadenceAnnual    ExpenseCadence = "annual"
	CadenceEpisodic  ExpenseCadence = "episodic"
)

// ClassifyExpense treats anything linked to maintenance or a tire purchase as
// episodic before looking at its category. Those payments are already covered
// by the forecast reserve and must not also become annual insurance.
func ClassifyExpense(category Category, linked bool) ExpenseCadence {
	if linked {
		return CadenceEpisodic
	}
	switch category {
	case Fuel, Wash, Parking:
		return CadenceRecurring
	case Insurance:
		return CadenceAnnual
	default:
		return CadenceEpisodic
	}
}
