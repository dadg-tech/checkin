package domain

import (
	"errors"
	"testing"
)

func settlementNetSum(report FamilySettlement) int64 {
	var sum int64
	for _, driver := range report.Drivers {
		sum += driver.NetKopecks
	}
	return sum
}

func applyTransfers(report FamilySettlement) map[UserID]int64 {
	balances := make(map[UserID]int64, len(report.Drivers))
	for _, driver := range report.Drivers {
		balances[driver.ActorID] = driver.NetKopecks
	}
	for _, transfer := range report.Transfers {
		balances[transfer.FromActorID] += transfer.AmountKopecks
		balances[transfer.ToActorID] -= transfer.AmountKopecks
	}
	return balances
}

func TestFamilySettlementEqualRoundingAndTransfers(t *testing.T) {
	t.Parallel()
	report, err := BuildFamilySettlement(FamilySettlementInput{
		From: "2026-12-01", To: "2026-12-31", Currency: "RUB", SplitMode: FamilySplitEqual,
		Participants: []SettlementParticipant{{1, "Ann"}, {2, "Bob"}, {3, "Cat"}},
		Expenses: []FamilySettlementExpense{
			{ActorID: 1, Date: "2026-12-02", AmountKopecks: 10000},
			{ActorID: 2, Date: "2026-12-03", AmountKopecks: 5001},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if report.TotalKopecks != 15001 || settlementNetSum(report) != 0 {
		t.Fatalf("total %d, nets sum %d", report.TotalKopecks, settlementNetSum(report))
	}
	want := []DriverSettlement{
		{ActorID: 1, DisplayName: "Ann", PaidKopecks: 10000, ShareKopecks: 5001, NetKopecks: 4999, ExpenseCount: 1},
		{ActorID: 2, DisplayName: "Bob", PaidKopecks: 5001, ShareKopecks: 5000, NetKopecks: 1, ExpenseCount: 1},
		{ActorID: 3, DisplayName: "Cat", PaidKopecks: 0, ShareKopecks: 5000, NetKopecks: -5000, ExpenseCount: 0},
	}
	if len(report.Drivers) != len(want) {
		t.Fatalf("drivers = %+v", report.Drivers)
	}
	for i := range want {
		if report.Drivers[i] != want[i] {
			t.Fatalf("driver %d = %+v, want %+v", i, report.Drivers[i], want[i])
		}
	}
	if len(report.Transfers) != 2 ||
		report.Transfers[0] != (SettlementTransfer{3, 1, 4999}) ||
		report.Transfers[1] != (SettlementTransfer{3, 2, 1}) {
		t.Fatalf("transfers = %+v", report.Transfers)
	}
	for id, balance := range applyTransfers(report) {
		if balance != 0 {
			t.Fatalf("balance for %d = %d after transfers", id, balance)
		}
	}
}

func TestFamilySettlementCustomSharesLargestRemainder(t *testing.T) {
	t.Parallel()
	report, err := BuildFamilySettlement(FamilySettlementInput{
		From: "2026-12-01", To: "2026-12-31", Currency: "RUB", SplitMode: FamilySplitCustom,
		CustomShares: map[UserID]int{1: 5000, 2: 3000, 3: 2000},
		Participants: []SettlementParticipant{{3, "Cat"}, {1, "Ann"}, {2, "Bob"}},
		Expenses: []FamilySettlementExpense{
			{ActorID: 1, Date: "2026-12-05", AmountKopecks: 10001},
			{ActorID: 1, Date: "2026-11-30", AmountKopecks: 999},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if report.TotalKopecks != 10001 || settlementNetSum(report) != 0 {
		t.Fatalf("total %d, nets sum %d", report.TotalKopecks, settlementNetSum(report))
	}
	if report.Drivers[0].ShareKopecks != 5001 || report.Drivers[1].ShareKopecks != 3000 || report.Drivers[2].ShareKopecks != 2000 {
		t.Fatalf("shares = %+v", report.Drivers)
	}
	if len(report.Transfers) != 2 {
		t.Fatalf("transfers = %+v", report.Transfers)
	}
	for id, balance := range applyTransfers(report) {
		if balance != 0 {
			t.Fatalf("balance for %d = %d after transfers", id, balance)
		}
	}
}

func TestFamilySettlementRefundsAndNegativeTotal(t *testing.T) {
	t.Parallel()
	report, err := BuildFamilySettlement(FamilySettlementInput{
		From: "2026-12-01", To: "2026-12-31", SplitMode: FamilySplitEqual,
		Participants: []SettlementParticipant{{1, "Ann"}, {2, "Bob"}},
		Expenses: []FamilySettlementExpense{
			{ActorID: 1, Date: "2026-12-01", AmountKopecks: 10000},
			{ActorID: 1, Date: "2026-12-02", AmountKopecks: 20010, IsRefund: true},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if report.TotalKopecks != -10010 || settlementNetSum(report) != 0 {
		t.Fatalf("total %d, nets sum %d", report.TotalKopecks, settlementNetSum(report))
	}
	// -10010 / 2 = -5005 exactly.
	if report.Drivers[0].ShareKopecks != -5005 || report.Drivers[1].ShareKopecks != -5005 {
		t.Fatalf("drivers = %+v", report.Drivers)
	}
	if report.Transfers[0] != (SettlementTransfer{1, 2, 5005}) {
		t.Fatalf("transfers = %+v", report.Transfers)
	}
}

func TestFamilySettlementCustomSharesLargeTotalDoesNotOverflow(t *testing.T) {
	t.Parallel()
	const total = int64(1000000000000000)
	report, err := BuildFamilySettlement(FamilySettlementInput{
		From: "2026-12-01", To: "2026-12-31", Currency: "RUB", SplitMode: FamilySplitCustom,
		CustomShares: map[UserID]int{1: 10000},
		Participants: []SettlementParticipant{{1, "Ann"}},
		Expenses:     []FamilySettlementExpense{{ActorID: 1, Date: "2026-12-01", AmountKopecks: total}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if report.TotalKopecks != total || len(report.Drivers) != 1 ||
		report.Drivers[0].ShareKopecks != total || report.Drivers[0].NetKopecks != 0 ||
		settlementNetSum(report) != 0 || len(report.Transfers) != 0 {
		t.Fatalf("large custom settlement = %+v", report)
	}
}

func TestFamilyBudgetAndSettlementValidation(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name  string
		input FamilySettlementInput
		field string
	}{
		{"range", FamilySettlementInput{From: "2026-12-02", To: "2026-12-01"}, "from"},
		{"date", FamilySettlementInput{From: "2026-13-01", To: "2026-12-01"}, "from"},
		{"custom sum", FamilySettlementInput{
			From: "2026-12-01", To: "2026-12-31", SplitMode: FamilySplitCustom,
			CustomShares: map[UserID]int{1: 9000},
			Participants: []SettlementParticipant{{1, "Ann"}},
		}, "customShares"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := BuildFamilySettlement(tc.input)
			var validation *ValidationError
			if !errors.As(err, &validation) || validation.Field != tc.field {
				t.Fatalf("error = %v", err)
			}
		})
	}
	err := ValidateFamilyBudget(FamilyBudget{
		MonthlyLimitMinor: 1000, SplitMode: FamilySplitCustom,
		CustomShares: map[UserID]int{1: 5000, 99: 5000},
	}, []UserID{1, 2})
	var validation *ValidationError
	if !errors.As(err, &validation) || validation.Field != "customShares" {
		t.Fatalf("foreign participant share = %v", err)
	}
	if err := ValidateFamilyBudget(FamilyBudget{
		MonthlyLimitMinor: 1000, SplitMode: FamilySplitCustom,
		CustomShares: map[UserID]int{1: 5000, 2: 5000},
	}, []UserID{1, 2}); err != nil {
		t.Fatalf("valid budget = %v", err)
	}
	if err := ValidateFamilyBudget(FamilyBudget{MonthlyLimitMinor: -1, SplitMode: FamilySplitEqual}, []UserID{1}); err == nil {
		t.Fatal("negative limit accepted")
	}
}
