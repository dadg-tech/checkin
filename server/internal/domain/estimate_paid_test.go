package domain

import "testing"

func TestCompareEstimatePaid(t *testing.T) {
	t.Parallel()
	estimate := "Замена масла 2000\nЗамена передних колодок 4000\nИтого 6000"
	paid := []PaidLine{
		{Name: "Замена масла ДВС 5W-30", Amount: 250_000},
		{Name: "Передние колодки", Amount: 400_000},
		{Name: "Диагностика подвески", Amount: 150_000},
		{Name: "<script>alert(1)</script>", Amount: 50_000},
	}
	got := CompareEstimatePaid(estimate, paid, 850_000)
	if !got.OK || got.EstimateTotal != 600_000 || got.PaidTotal != 850_000 || got.Delta != 250_000 || !got.HasPercent || got.Percent != 42 {
		t.Fatalf("totals: %+v", got)
	}
	if len(got.Increases) != 1 || got.Increases[0].Name != "Замена моторного масла" || got.Increases[0].Estimate != 200_000 || got.Increases[0].Paid != 250_000 {
		t.Fatalf("increases: %+v", got.Increases)
	}
	if len(got.Added) != 2 || got.Added[0].Name != "Диагностика подвески" || got.Added[1].Name != "<script>alert(1)</script>" {
		t.Fatalf("added: %+v", got.Added)
	}

	rear := CompareEstimatePaid("Замена задних колодок 3000\nИтого 3000", []PaidLine{{Name: "Замена передних колодок", Amount: 300_000}}, 300_000)
	if len(rear.Increases) != 0 || len(rear.Added) != 1 || rear.Delta != 0 {
		t.Fatalf("axles must not pair: %+v", rear)
	}
	oil := CompareEstimatePaid("Замена масла 1000\nИтого 1000", []PaidLine{{Name: "Замена масла АКПП", Amount: 100_000}}, 100_000)
	if len(oil.Increases) != 0 || len(oil.Added) != 1 {
		t.Fatalf("fluids must not pair: %+v", oil)
	}

	saved := CompareEstimatePaid("Замена масла 5000\nИтого 5000", []PaidLine{{Name: "Замена масла", Amount: 400_000}}, 400_000)
	if saved.Delta != -100_000 || saved.Percent != -20 || len(saved.Increases) != 0 {
		t.Fatalf("savings: %+v", saved)
	}
	same := CompareEstimatePaid("Фильтр салона 800\nИтого 800", []PaidLine{{Name: "Фильтр салона", Amount: 80_000}}, 80_000)
	if !same.OK || same.Delta != 0 || len(same.Added) != 0 || len(same.Increases) != 0 {
		t.Fatalf("same custom line: %+v", same)
	}
	if CompareEstimatePaid("без цены", nil, 0).OK {
		t.Fatal("empty estimate looked comparable")
	}
}
