package maintenance

import (
	"context"
	"testing"

	"checkin/server/internal/domain"
)

type existingPayment struct {
	t      *testing.T
	claims int
}

func (p *existingPayment) ClaimPayment(_ context.Context, id int64) (domain.Kopecks, error) {
	if id != 42 {
		p.t.Fatalf("unexpected payment %d", id)
	}
	p.claims++
	return 9000, nil
}

func (p *existingPayment) CreatePayment(context.Context, domain.Expense) (domain.Expense, error) {
	p.t.Fatal("created a duplicate payment")
	return domain.Expense{}, nil
}

func (p *existingPayment) SaveLog(_ context.Context, log domain.ServiceLog, _ []domain.SupplyUse, payment *domain.Expense) (ServiceLogResult, error) {
	if payment != nil || log.ExpenseID == nil || *log.ExpenseID != 42 {
		p.t.Fatalf("lost payment link: %+v, %+v", log, payment)
	}
	return ServiceLogResult{Log: log}, nil
}

func TestSingleJobClaimsWholePaymentAndOrderKeepsAllocation(t *testing.T) {
	t.Parallel()
	store := &existingPayment{t: t}
	log := domain.ServiceLog{Kind: domain.LogRepair, ExpenseID: new(int64(42))}
	single, err := RecordWork(t.Context(), store, log, domain.WorkInput{}, domain.Service)
	if err != nil || single.Log.Amount == nil || *single.Log.Amount != 9000 || store.claims != 1 {
		t.Fatalf("single job: %+v, %v", single, err)
	}
	log.Amount = new(domain.Kopecks(3000))
	line, err := AppendLog(t.Context(), store, log, nil, domain.Service, nil)
	if err != nil || line.Log.Amount == nil || *line.Log.Amount != 3000 || store.claims != 1 {
		t.Fatalf("order line: %+v, %v", line, err)
	}
}
