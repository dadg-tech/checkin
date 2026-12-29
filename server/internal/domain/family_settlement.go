package domain

import (
	"math/big"
	"sort"
	"time"
)

const ShareBasisPoints = 10000

type FamilySplitMode string

const (
	FamilySplitEqual  FamilySplitMode = "equal"
	FamilySplitCustom FamilySplitMode = "custom"
)

func ValidMemberRole(role string) bool {
	return role == string(RoleEditor) || role == string(RoleFuelOnly) || role == string(RoleViewer)
}

func (m FamilySplitMode) Valid() bool {
	return m == FamilySplitEqual || m == FamilySplitCustom
}

type FamilyBudget struct {
	CarID             CarID           `json:"carId"`
	MonthlyLimitMinor int64           `json:"monthlyLimitMinor"`
	SplitMode         FamilySplitMode `json:"splitMode"`
	CustomShares      map[UserID]int  `json:"customShares"`
	Currency          string          `json:"currency"`
	UpdatedAt         string          `json:"updatedAt"`
}

type FamilyBudgetInput struct {
	MonthlyLimitMinor int64           `json:"monthlyLimitMinor"`
	SplitMode         FamilySplitMode `json:"splitMode"`
	CustomShares      map[UserID]int  `json:"customShares,omitempty"`
}

func ValidateFamilyBudget(budget FamilyBudget, participants []UserID) error {
	if budget.MonthlyLimitMinor < 0 {
		return &ValidationError{Field: "monthlyLimitMinor", Message: "Лимит должен быть неотрицательным числом в копейках."}
	}
	if !budget.SplitMode.Valid() {
		return &ValidationError{Field: "splitMode", Message: "Выберите режим деления: equal или custom."}
	}
	if budget.SplitMode != FamilySplitCustom {
		return nil
	}
	if len(budget.CustomShares) == 0 {
		return &ValidationError{Field: "customShares", Message: "Укажите доли участников в базисных пунктах."}
	}
	allowed := make(map[UserID]bool, len(participants))
	for _, id := range participants {
		allowed[id] = true
	}
	sum := 0
	for id, bps := range budget.CustomShares {
		if id <= 0 || !allowed[id] {
			return &ValidationError{Field: "customShares", Message: "Доля указана для участника этой машины."}
		}
		if bps < 0 || bps > ShareBasisPoints {
			return &ValidationError{Field: "customShares", Message: "Доля должна быть от 0 до 10000 базисных пунктов."}
		}
		sum += bps
	}
	if sum != ShareBasisPoints {
		return &ValidationError{Field: "customShares", Message: "Сумма долей должна равняться 10000 базисных пунктов (100%)."}
	}
	return nil
}

type SettlementParticipant struct {
	ActorID     UserID `json:"actorId"`
	DisplayName string `json:"displayName"`
}

type FamilySettlementExpense struct {
	ActorID       UserID `json:"actorId"`
	Date          string `json:"date"`
	AmountKopecks int64  `json:"amountKopecks"`
	IsRefund      bool   `json:"isRefund"`
}

type FamilySettlementInput struct {
	From              string                    `json:"from"`
	To                string                    `json:"to"`
	Currency          string                    `json:"currency"`
	MonthlyLimitMinor int64                     `json:"monthlyLimitMinor"`
	SplitMode         FamilySplitMode           `json:"splitMode"`
	CustomShares      map[UserID]int            `json:"customShares"`
	Participants      []SettlementParticipant   `json:"participants"`
	Expenses          []FamilySettlementExpense `json:"expenses"`
}

type DriverSettlement struct {
	ActorID      UserID `json:"actorId"`
	DisplayName  string `json:"displayName"`
	PaidKopecks  int64  `json:"paidKopecks"`
	ShareKopecks int64  `json:"shareKopecks"`
	NetKopecks   int64  `json:"netKopecks"`
	ExpenseCount int    `json:"expenseCount"`
}

type SettlementTransfer struct {
	FromActorID   UserID `json:"fromActorId"`
	ToActorID     UserID `json:"toActorId"`
	AmountKopecks int64  `json:"amountKopecks"`
}

type FamilySettlement struct {
	From              string               `json:"from"`
	To                string               `json:"to"`
	Currency          string               `json:"currency"`
	MonthlyLimitMinor int64                `json:"monthlyLimitMinor"`
	SplitMode         FamilySplitMode      `json:"splitMode"`
	TotalKopecks      int64                `json:"totalKopecks"`
	Drivers           []DriverSettlement   `json:"drivers"`
	Transfers         []SettlementTransfer `json:"transfers"`
}

// BuildFamilySettlement is pure and deterministic: integer kopecks are split
// by largest remainder (custom) or stable ActorID order (equal), so the sum
// of all shares equals the total and the sum of net balances is always zero.
func BuildFamilySettlement(input FamilySettlementInput) (FamilySettlement, error) {
	if err := ValidateDate("from", input.From); err != nil {
		return FamilySettlement{}, err
	}
	if err := ValidateDate("to", input.To); err != nil {
		return FamilySettlement{}, err
	}
	from, _ := time.Parse(time.DateOnly, input.From)
	to, _ := time.Parse(time.DateOnly, input.To)
	if from.After(to) {
		return FamilySettlement{}, &ValidationError{Field: "from", Message: "Начало периода не может быть позже конца."}
	}
	mode := input.SplitMode
	if mode == "" {
		mode = FamilySplitEqual
	}
	if !mode.Valid() {
		return FamilySettlement{}, &ValidationError{Field: "splitMode", Message: "Выберите режим деления: equal или custom."}
	}

	names := make(map[UserID]string, len(input.Participants))
	for _, p := range input.Participants {
		if p.ActorID > 0 {
			names[p.ActorID] = p.DisplayName
		}
	}
	if mode == FamilySplitCustom {
		for id := range input.CustomShares {
			if _, ok := names[id]; !ok && id > 0 {
				names[id] = ""
			}
		}
	}

	paid := make(map[UserID]int64, len(names))
	counts := make(map[UserID]int, len(names))
	for id := range names {
		paid[id] = 0
	}
	var total int64
	for _, expense := range input.Expenses {
		if expense.Date < input.From || expense.Date > input.To {
			continue
		}
		actor := expense.ActorID
		if actor <= 0 {
			continue
		}
		if _, ok := names[actor]; !ok {
			names[actor] = ""
			paid[actor] = 0
		}
		amount := expense.AmountKopecks
		if expense.IsRefund {
			amount = -amount
		}
		paid[actor] += amount
		counts[actor]++
		total += amount
	}

	ids := make([]UserID, 0, len(names))
	for id := range names {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })

	shares := make(map[UserID]int64, len(ids))
	if mode == FamilySplitCustom {
		sum := 0
		for _, id := range ids {
			bps := input.CustomShares[id]
			if bps < 0 || bps > ShareBasisPoints {
				return FamilySettlement{}, &ValidationError{Field: "customShares", Message: "Доля должна быть от 0 до 10000 базисных пунктов."}
			}
			sum += bps
		}
		if sum != ShareBasisPoints {
			return FamilySettlement{}, &ValidationError{Field: "customShares", Message: "Сумма долей должна равняться 10000 базисных пунктов (100%)."}
		}
		type remainder struct {
			id UserID
			r  int64
		}
		remainders := make([]remainder, 0, len(ids))
		var assigned int64
		for _, id := range ids {
			q, r := splitBasisPoints(total, input.CustomShares[id])
			shares[id] = q
			assigned += q
			remainders = append(remainders, remainder{id: id, r: r})
		}
		sort.SliceStable(remainders, func(i, j int) bool {
			if remainders[i].r != remainders[j].r {
				return remainders[i].r > remainders[j].r
			}
			return remainders[i].id < remainders[j].id
		})
		left := total - assigned
		for i := 0; i < len(remainders) && left > 0; i++ {
			shares[remainders[i].id]++
			left--
		}
	} else if len(ids) > 0 {
		q, r := floorDivRem(total, int64(len(ids)))
		for i, id := range ids {
			shares[id] = q
			if int64(i) < r {
				shares[id]++
			}
		}
	}

	drivers := make([]DriverSettlement, 0, len(ids))
	for _, id := range ids {
		net := paid[id] - shares[id]
		drivers = append(drivers, DriverSettlement{
			ActorID: id, DisplayName: names[id], PaidKopecks: paid[id],
			ShareKopecks: shares[id], NetKopecks: net, ExpenseCount: counts[id],
		})
	}

	transfers := make([]SettlementTransfer, 0)
	type balance struct {
		id   UserID
		left int64
	}
	debtors := make([]balance, 0)
	creditors := make([]balance, 0)
	for _, d := range drivers {
		if d.NetKopecks < 0 {
			debtors = append(debtors, balance{id: d.ActorID, left: -d.NetKopecks})
		} else if d.NetKopecks > 0 {
			creditors = append(creditors, balance{id: d.ActorID, left: d.NetKopecks})
		}
	}
	ci := 0
	for di := 0; di < len(debtors) && ci < len(creditors); {
		amount := debtors[di].left
		if creditors[ci].left < amount {
			amount = creditors[ci].left
		}
		transfers = append(transfers, SettlementTransfer{
			FromActorID: debtors[di].id, ToActorID: creditors[ci].id, AmountKopecks: amount,
		})
		debtors[di].left -= amount
		creditors[ci].left -= amount
		if debtors[di].left == 0 {
			di++
		}
		if creditors[ci].left == 0 {
			ci++
		}
	}

	return FamilySettlement{
		From: input.From, To: input.To, Currency: input.Currency,
		MonthlyLimitMinor: input.MonthlyLimitMinor, SplitMode: mode,
		TotalKopecks: total, Drivers: drivers, Transfers: transfers,
	}, nil
}

// splitBasisPoints multiplies in big.Int so large totals never overflow
// before dividing by the basis-point denominator.
func splitBasisPoints(total int64, weight int) (int64, int64) {
	var product, divisor, quotient, remainder big.Int
	product.SetInt64(total)
	product.Mul(&product, big.NewInt(int64(weight)))
	divisor.SetInt64(ShareBasisPoints)
	quotient.QuoRem(&product, &divisor, &remainder)
	if remainder.Sign() < 0 {
		quotient.Sub(&quotient, big.NewInt(1))
		remainder.Add(&remainder, &divisor)
	}
	return quotient.Int64(), remainder.Int64()
}

// floorDivRem returns q = floor(a/b) and r in [0, b) for positive b.
func floorDivRem(a, b int64) (int64, int64) {
	q, r := a/b, a%b
	if r < 0 {
		r += b
		q--
	}
	return q, r
}
