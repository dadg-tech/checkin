package domain

import (
	"fmt"
	"math/big"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	MaxValuationAmountKopecks = int64(1_000_000_000_000)
	MaxValuationNoteRunes     = 280
	MaxFinancingPrincipal     = int64(1_000_000_000_000)
	MaxFinancingAnnualRateBps = int64(10_000)
	MaxFinancingTermMonths    = 600
	monthlyRateDenominator    = int64(120_000)
	maxFinancingExtraPayments = 600
)

type ValuationSource string

const (
	ValuationManual ValuationSource = "manual"
	ValuationMarket ValuationSource = "market"
)

func (s ValuationSource) Valid() bool {
	return s == ValuationManual || s == ValuationMarket
}

type ValuationInput struct {
	ValuedOn      string          `json:"valuedOn"`
	AmountKopecks int64           `json:"amountKopecks"`
	Source        ValuationSource `json:"source"`
	Note          string          `json:"note"`
}

type CarValuation struct {
	ID            int64           `json:"id"`
	ValuedOn      string          `json:"valuedOn"`
	AmountKopecks int64           `json:"amountKopecks"`
	Source        ValuationSource `json:"source"`
	Note          string          `json:"note"`
	CreatedAt     string          `json:"createdAt"`
}

func (in *ValuationInput) Normalize() error {
	in.ValuedOn = strings.TrimSpace(in.ValuedOn)
	if err := ValidateDate("valuedOn", in.ValuedOn); err != nil {
		return err
	}
	today := MaxClientToday()
	if in.ValuedOn > today {
		return &ValidationError{"valuedOn", "Дата оценки не может быть в будущем."}
	}
	if in.AmountKopecks <= 0 || in.AmountKopecks > MaxValuationAmountKopecks {
		return &ValidationError{"amountKopecks", "Укажите стоимость в копейках — целое положительное число."}
	}
	if in.Source == "" {
		in.Source = ValuationManual
	}
	if !in.Source.Valid() {
		return &ValidationError{"source", "Источник оценки: manual или market."}
	}
	in.Note = strings.TrimSpace(in.Note)
	if strings.ContainsFunc(in.Note, func(r rune) bool {
		return unicode.IsControl(r) || r == '\u2028' || r == '\u2029'
	}) {
		return &ValidationError{"note", "Введите комментарий в одну строку без управляющих символов."}
	}
	if utf8.RuneCountInString(in.Note) > MaxValuationNoteRunes {
		return &ValidationError{"note", fmt.Sprintf("Максимальная длина — %d символов.", MaxValuationNoteRunes)}
	}
	return nil
}

// DepreciationInput carries the data needed to evaluate depreciation and TCO.
// Valuations may be supplied in any order; the latest valuedOn wins, then the
// highest ID for the same date.
type DepreciationInput struct {
	PurchaseDate          string
	PurchasePriceKopecks  *int64
	InitialOdometerKm     *int64
	CurrentOdometerKm     int64
	Valuations            []CarValuation
	OperatingCostsKopecks int64
}

type DepreciationSummary struct {
	PurchasePriceKopecks               *int64           `json:"purchasePriceKopecks"`
	PurchaseDate                       *string          `json:"purchaseDate"`
	LatestValuationKopecks             *int64           `json:"latestValuationKopecks"`
	LatestValuedOn                     *string          `json:"latestValuedOn"`
	LatestValuationSource              *ValuationSource `json:"latestValuationSource"`
	ValuationCount                     int              `json:"valuationCount"`
	DepreciationKopecks                *int64           `json:"depreciationKopecks"`
	AnnualizedDepreciationKopecks      *int64           `json:"annualizedDepreciationKopecks"`
	OwnershipDays                      int64            `json:"ownershipDays"`
	OwnedDistanceKm                    int64            `json:"ownedDistanceKm"`
	DepreciationPerKmKopecks           *int64           `json:"depreciationPerKmKopecks"`
	OperatingCostsKopecks              int64            `json:"operatingCostsKopecks"`
	TcoWithoutDepreciationKopecks      int64            `json:"tcoWithoutDepreciationKopecks"`
	TcoWithDepreciationKopecks         *int64           `json:"tcoWithDepreciationKopecks"`
	TcoPerKmWithoutDepreciationKopecks *int64           `json:"tcoPerKmWithoutDepreciationKopecks"`
	TcoPerKmWithDepreciationKopecks    *int64           `json:"tcoPerKmWithDepreciationKopecks"`
}

type ValuationsResponse struct {
	Items   []CarValuation      `json:"items"`
	Summary DepreciationSummary `json:"summary"`
}

func roundRatioHalfUp(value, denominator int64) int64 {
	if denominator <= 0 {
		return 0
	}
	negative := value < 0
	if negative {
		value = -value
	}
	quotient := value / denominator
	if value%denominator*2 >= denominator {
		quotient++
	}
	if negative {
		quotient = -quotient
	}
	return quotient
}

func latestValuation(valuations []CarValuation) *CarValuation {
	var latest *CarValuation
	for i := range valuations {
		v := &valuations[i]
		if latest == nil || v.ValuedOn > latest.ValuedOn ||
			(v.ValuedOn == latest.ValuedOn && v.ID >= latest.ID) {
			latest = v
		}
	}
	return latest
}

// ComputeDepreciation compares the purchase price with the latest valuation and
// combines operating costs with depreciation into total cost of ownership.
func ComputeDepreciation(in DepreciationInput) DepreciationSummary {
	summary := DepreciationSummary{
		ValuationCount:                len(in.Valuations),
		OperatingCostsKopecks:         in.OperatingCostsKopecks,
		TcoWithoutDepreciationKopecks: in.OperatingCostsKopecks,
	}
	if in.PurchasePriceKopecks != nil {
		price := *in.PurchasePriceKopecks
		summary.PurchasePriceKopecks = &price
	}
	if trimmed := strings.TrimSpace(in.PurchaseDate); trimmed != "" {
		date := trimmed
		summary.PurchaseDate = &date
	}
	if initial := in.InitialOdometerKm; initial != nil && *initial > 0 && in.CurrentOdometerKm > *initial {
		summary.OwnedDistanceKm = in.CurrentOdometerKm - *initial
	}

	latest := latestValuation(in.Valuations)
	if latest != nil {
		amount := latest.AmountKopecks
		valuedOn := latest.ValuedOn
		source := latest.Source
		summary.LatestValuationKopecks = &amount
		summary.LatestValuedOn = &valuedOn
		summary.LatestValuationSource = &source
	}

	if summary.PurchasePriceKopecks != nil && summary.LatestValuationKopecks != nil {
		depreciation := *summary.PurchasePriceKopecks - *summary.LatestValuationKopecks
		summary.DepreciationKopecks = &depreciation

		if summary.PurchaseDate != nil && summary.LatestValuedOn != nil {
			days := CalendarDaysBetween(*summary.PurchaseDate, *summary.LatestValuedOn)
			if days > 0 {
				summary.OwnershipDays = days
				annualized := roundRatioHalfUp(depreciation*365, days)
				summary.AnnualizedDepreciationKopecks = &annualized
			}
		}
		if summary.OwnedDistanceKm > 0 {
			perKm := roundRatioHalfUp(depreciation, summary.OwnedDistanceKm)
			summary.DepreciationPerKmKopecks = &perKm
		}
		withDepreciation := in.OperatingCostsKopecks + depreciation
		summary.TcoWithDepreciationKopecks = &withDepreciation
	}

	if summary.OwnedDistanceKm > 0 {
		perKm := roundRatioHalfUp(summary.TcoWithoutDepreciationKopecks, summary.OwnedDistanceKm)
		summary.TcoPerKmWithoutDepreciationKopecks = &perKm
		if summary.TcoWithDepreciationKopecks != nil {
			withPerKm := roundRatioHalfUp(*summary.TcoWithDepreciationKopecks, summary.OwnedDistanceKm)
			summary.TcoPerKmWithDepreciationKopecks = &withPerKm
		}
	}
	return summary
}

type FinancingKind string

const (
	FinancingLoan  FinancingKind = "loan"
	FinancingLease FinancingKind = "lease"
)

func (k FinancingKind) Valid() bool {
	return k == FinancingLoan || k == FinancingLease
}

type AmortizationScheduleType string

const (
	ScheduleAnnuity        AmortizationScheduleType = "annuity"
	ScheduleDifferentiated AmortizationScheduleType = "differentiated"
)

func (t AmortizationScheduleType) Valid() bool {
	return t == ScheduleAnnuity || t == ScheduleDifferentiated
}

type FinancingExtraPayment struct {
	Month         int   `json:"month"`
	AmountKopecks int64 `json:"amountKopecks"`
	Recurring     bool  `json:"recurring"`
}

type FinancingInput struct {
	Kind             FinancingKind            `json:"kind"`
	PrincipalKopecks int64                    `json:"principalKopecks"`
	AnnualRateBps    int64                    `json:"annualRateBps"`
	TermMonths       int                      `json:"termMonths"`
	StartDate        string                   `json:"startDate"`
	ScheduleType     AmortizationScheduleType `json:"scheduleType"`
	ExtraPayments    []FinancingExtraPayment  `json:"extraPayments"`
}

type Financing struct {
	FinancingInput
	UpdatedAt string `json:"updatedAt"`
}

type FinancingResponse struct {
	Financing *Financing            `json:"financing"`
	Schedule  *AmortizationSchedule `json:"schedule"`
}

func validateFinancingTerms(in *FinancingInput) error {
	in.Kind = FinancingKind(strings.TrimSpace(string(in.Kind)))
	if !in.Kind.Valid() {
		return &ValidationError{"kind", "Тип финансирования: loan или lease."}
	}
	if in.PrincipalKopecks <= 0 || in.PrincipalKopecks > MaxFinancingPrincipal {
		return &ValidationError{"principalKopecks", "Укажите сумму в копейках — целое положительное число."}
	}
	if in.AnnualRateBps < 0 || in.AnnualRateBps > MaxFinancingAnnualRateBps {
		return &ValidationError{"annualRateBps", "Укажите годовую ставку в базисных пунктах от 0 до 10000."}
	}
	if in.TermMonths < 1 || in.TermMonths > MaxFinancingTermMonths {
		return &ValidationError{"termMonths", "Укажите срок от 1 до 600 месяцев."}
	}
	in.StartDate = strings.TrimSpace(in.StartDate)
	if err := ValidateDate("startDate", in.StartDate); err != nil {
		return err
	}
	if in.StartDate > MaxClientToday() {
		return &ValidationError{"startDate", "Дата начала не может быть в будущем."}
	}
	in.ScheduleType = AmortizationScheduleType(strings.TrimSpace(string(in.ScheduleType)))
	if !in.ScheduleType.Valid() {
		return &ValidationError{"scheduleType", "Тип графика: annuity или differentiated."}
	}
	return nil
}

func validateExtraPayments(extras []FinancingExtraPayment, termMonths int) error {
	if len(extras) > maxFinancingExtraPayments {
		return &ValidationError{"extraPayments", "Слишком много досрочных платежей."}
	}
	for i, extra := range extras {
		if extra.Month < 1 || extra.Month > termMonths {
			return &ValidationError{fmt.Sprintf("extraPayments[%d].month", i),
				fmt.Sprintf("Укажите месяц платежа от 1 до %d.", termMonths)}
		}
		if extra.AmountKopecks <= 0 || extra.AmountKopecks > MaxFinancingPrincipal {
			return &ValidationError{fmt.Sprintf("extraPayments[%d].amountKopecks", i),
				"Укажите сумму досрочного платежа — целое положительное число."}
		}
	}
	return nil
}

func (in *FinancingInput) Normalize() error {
	if err := validateFinancingTerms(in); err != nil {
		return err
	}
	if in.ExtraPayments == nil {
		in.ExtraPayments = []FinancingExtraPayment{}
	}
	return validateExtraPayments(in.ExtraPayments, in.TermMonths)
}

type EarlyPayoffSimulationInput struct {
	LumpSumKopecks        int64 `json:"lumpSumKopecks"`
	LumpSumMonth          int   `json:"lumpSumMonth"`
	RecurringExtraKopecks int64 `json:"recurringExtraKopecks"`
	RecurringStartMonth   int   `json:"recurringStartMonth"`
}

func (in *EarlyPayoffSimulationInput) normalize(termMonths int) error {
	if in.LumpSumKopecks < 0 || in.LumpSumKopecks > MaxFinancingPrincipal {
		return &ValidationError{"lumpSumKopecks", "Укажите сумму разового платежа от 0 до 1 000 000 000 000 копеек."}
	}
	if in.RecurringExtraKopecks < 0 || in.RecurringExtraKopecks > MaxFinancingPrincipal {
		return &ValidationError{"recurringExtraKopecks", "Укажите сумму регулярного платежа от 0 до 1 000 000 000 000 копеек."}
	}
	if in.LumpSumKopecks > 0 && in.LumpSumMonth == 0 {
		in.LumpSumMonth = 1
	}
	if in.LumpSumMonth != 0 && (in.LumpSumMonth < 1 || in.LumpSumMonth > termMonths) {
		return &ValidationError{"lumpSumMonth", fmt.Sprintf("Укажите месяц разового платежа от 1 до %d.", termMonths)}
	}
	if in.RecurringExtraKopecks > 0 && in.RecurringStartMonth == 0 {
		in.RecurringStartMonth = 1
	}
	if in.RecurringStartMonth != 0 && (in.RecurringStartMonth < 1 || in.RecurringStartMonth > termMonths) {
		return &ValidationError{"recurringStartMonth", fmt.Sprintf("Укажите начальный месяц регулярного платежа от 1 до %d.", termMonths)}
	}
	return nil
}

func (in EarlyPayoffSimulationInput) extraPayments() []FinancingExtraPayment {
	extras := make([]FinancingExtraPayment, 0, 2)
	if in.LumpSumKopecks > 0 {
		extras = append(extras, FinancingExtraPayment{Month: in.LumpSumMonth, AmountKopecks: in.LumpSumKopecks})
	}
	if in.RecurringExtraKopecks > 0 {
		extras = append(extras, FinancingExtraPayment{
			Month: in.RecurringStartMonth, AmountKopecks: in.RecurringExtraKopecks, Recurring: true,
		})
	}
	return extras
}

type AmortizationEntry struct {
	Month            int    `json:"month"`
	Date             string `json:"date"`
	PaymentKopecks   int64  `json:"paymentKopecks"`
	InterestKopecks  int64  `json:"interestKopecks"`
	PrincipalKopecks int64  `json:"principalKopecks"`
	ExtraKopecks     int64  `json:"extraKopecks"`
	TotalPaidKopecks int64  `json:"totalPaidKopecks"`
	BalanceKopecks   int64  `json:"balanceKopecks"`
}

type AmortizationSchedule struct {
	ScheduleType          AmortizationScheduleType `json:"scheduleType"`
	PrincipalKopecks      int64                    `json:"principalKopecks"`
	AnnualRateBps         int64                    `json:"annualRateBps"`
	TermMonths            int                      `json:"termMonths"`
	StartDate             string                   `json:"startDate"`
	MonthlyPaymentKopecks int64                    `json:"monthlyPaymentKopecks"`
	FirstPaymentKopecks   int64                    `json:"firstPaymentKopecks"`
	LastPaymentKopecks    int64                    `json:"lastPaymentKopecks"`
	TotalInterestKopecks  int64                    `json:"totalInterestKopecks"`
	TotalPaidKopecks      int64                    `json:"totalPaidKopecks"`
	PayoffMonths          int                      `json:"payoffMonths"`
	PayoffDate            string                   `json:"payoffDate"`
	Entries               []AmortizationEntry      `json:"entries"`
}

type EarlyPayoffSimulation struct {
	Baseline              AmortizationSchedule `json:"baseline"`
	Simulated             AmortizationSchedule `json:"simulated"`
	InterestSavedKopecks  int64                `json:"interestSavedKopecks"`
	TotalPaidSavedKopecks int64                `json:"totalPaidSavedKopecks"`
	MonthsReduced         int                  `json:"monthsReduced"`
}

func ratPow(base *big.Rat, exponent int) *big.Rat {
	result := big.NewRat(1, 1)
	power := new(big.Rat).Set(base)
	for e := exponent; e > 0; e >>= 1 {
		if e&1 == 1 {
			result.Mul(result, power)
		}
		if e > 1 {
			power.Mul(power, power)
		}
	}
	return result
}

func ratCeil(value *big.Rat) int64 {
	numerator := new(big.Int).Set(value.Num())
	denominator := new(big.Int).Set(value.Denom())
	quotient, remainder := new(big.Int).QuoRem(numerator, denominator, new(big.Int))
	if remainder.Sign() > 0 {
		quotient.Add(quotient, big.NewInt(1))
	}
	return quotient.Int64()
}

func ratRoundHalfUp(value *big.Rat) int64 {
	numerator := new(big.Int).Set(value.Num())
	denominator := new(big.Int).Set(value.Denom())
	negative := numerator.Sign() < 0
	if negative {
		numerator.Neg(numerator)
	}
	quotient, remainder := new(big.Int).QuoRem(numerator, denominator, new(big.Int))
	if new(big.Int).Lsh(remainder, 1).Cmp(denominator) >= 0 {
		quotient.Add(quotient, big.NewInt(1))
	}
	if negative {
		quotient.Neg(quotient)
	}
	return quotient.Int64()
}

func annuityPayment(principal, annualRateBps int64, termMonths int) int64 {
	if annualRateBps == 0 {
		payment := ratCeil(new(big.Rat).SetFrac(big.NewInt(principal), big.NewInt(int64(termMonths))))
		if payment < 1 {
			payment = 1
		}
		return payment
	}
	rate := new(big.Rat).SetFrac(big.NewInt(annualRateBps), big.NewInt(monthlyRateDenominator))
	onePlus := new(big.Rat).Add(big.NewRat(1, 1), rate)
	growth := ratPow(onePlus, termMonths)
	numerator := new(big.Rat).Mul(new(big.Rat).SetInt64(principal), rate)
	numerator.Mul(numerator, growth)
	denominator := new(big.Rat).Sub(growth, big.NewRat(1, 1))
	numerator.Quo(numerator, denominator)
	payment := ratCeil(numerator)
	minimum := monthlyInterestKopecks(principal, annualRateBps) + 1
	if payment < minimum {
		payment = minimum
	}
	if payment < 1 {
		payment = 1
	}
	return payment
}

func monthlyInterestKopecks(balance, annualRateBps int64) int64 {
	if balance <= 0 || annualRateBps <= 0 {
		return 0
	}
	return (balance*annualRateBps + monthlyRateDenominator/2) / monthlyRateDenominator
}

func extraPaymentForMonth(extras []FinancingExtraPayment, month int, cap int64) int64 {
	total := int64(0)
	for _, extra := range extras {
		if extra.Month != month && !(extra.Recurring && month >= extra.Month) {
			continue
		}
		if extra.AmountKopecks >= cap-total {
			return cap
		}
		total += extra.AmountKopecks
	}
	return total
}

// BuildAmortizationSchedule produces an integer-kopeck payment schedule.
// Interest is rounded half up each month, the annuity payment comes from the
// exact rational annuity formula, and the final payment clears any residue.
// Extra payments are applied after the regular payment in their month.
func BuildAmortizationSchedule(in FinancingInput, extras []FinancingExtraPayment) (AmortizationSchedule, error) {
	if err := validateFinancingTerms(&in); err != nil {
		return AmortizationSchedule{}, err
	}
	if err := validateExtraPayments(extras, in.TermMonths); err != nil {
		return AmortizationSchedule{}, err
	}
	monthlyPayment := int64(0)
	if in.ScheduleType == ScheduleAnnuity {
		monthlyPayment = annuityPayment(in.PrincipalKopecks, in.AnnualRateBps, in.TermMonths)
	}
	differentiatedPrincipal := int64(0)
	if in.ScheduleType == ScheduleDifferentiated {
		differentiatedPrincipal = roundRatioHalfUp(in.PrincipalKopecks, int64(in.TermMonths))
		if differentiatedPrincipal < 1 {
			differentiatedPrincipal = 1
		}
	}

	schedule := AmortizationSchedule{
		ScheduleType:          in.ScheduleType,
		PrincipalKopecks:      in.PrincipalKopecks,
		AnnualRateBps:         in.AnnualRateBps,
		TermMonths:            in.TermMonths,
		StartDate:             in.StartDate,
		MonthlyPaymentKopecks: monthlyPayment,
		PayoffDate:            in.StartDate,
		Entries:               []AmortizationEntry{},
	}
	remaining := in.PrincipalKopecks
	for month := 1; month <= in.TermMonths && remaining > 0; month++ {
		interest := monthlyInterestKopecks(remaining, in.AnnualRateBps)
		var principalPart, regular int64
		if in.ScheduleType == ScheduleAnnuity {
			if month == in.TermMonths {
				principalPart = remaining
				regular = principalPart + interest
			} else {
				regular = monthlyPayment
				if regular > remaining+interest {
					regular = remaining + interest
				}
				principalPart = regular - interest
				if principalPart < 0 {
					principalPart = 0
					regular = interest
				}
				if principalPart > remaining {
					principalPart = remaining
					regular = principalPart + interest
				}
			}
		} else {
			principalPart = differentiatedPrincipal
			if month == in.TermMonths || principalPart > remaining {
				principalPart = remaining
			}
			regular = principalPart + interest
		}
		extra := extraPaymentForMonth(extras, month, remaining-principalPart)
		if remaining-principalPart < extra {
			extra = remaining - principalPart
		}
		if extra < 0 {
			extra = 0
		}
		balanceAfter := remaining - principalPart - extra
		entry := AmortizationEntry{
			Month:            month,
			Date:             AddCalendarMonths(in.StartDate, int64(month-1)),
			PaymentKopecks:   regular,
			InterestKopecks:  interest,
			PrincipalKopecks: principalPart,
			ExtraKopecks:     extra,
			TotalPaidKopecks: regular + extra,
			BalanceKopecks:   balanceAfter,
		}
		schedule.Entries = append(schedule.Entries, entry)
		schedule.TotalInterestKopecks += interest
		schedule.TotalPaidKopecks += entry.TotalPaidKopecks
		schedule.PayoffMonths = month
		schedule.PayoffDate = entry.Date
		remaining = balanceAfter
	}
	if len(schedule.Entries) > 0 {
		schedule.FirstPaymentKopecks = schedule.Entries[0].PaymentKopecks
		schedule.LastPaymentKopecks = schedule.Entries[len(schedule.Entries)-1].PaymentKopecks
	}
	return schedule, nil
}

// SimulateEarlyPayoff compares the contractual schedule with the same loan
// under one lump sum and/or a recurring monthly extra payment.
func SimulateEarlyPayoff(fin FinancingInput, input EarlyPayoffSimulationInput) (EarlyPayoffSimulation, error) {
	if err := validateFinancingTerms(&fin); err != nil {
		return EarlyPayoffSimulation{}, err
	}
	if err := input.normalize(fin.TermMonths); err != nil {
		return EarlyPayoffSimulation{}, err
	}
	baseline, err := BuildAmortizationSchedule(fin, nil)
	if err != nil {
		return EarlyPayoffSimulation{}, err
	}
	simulated, err := BuildAmortizationSchedule(fin, input.extraPayments())
	if err != nil {
		return EarlyPayoffSimulation{}, err
	}
	return EarlyPayoffSimulation{
		Baseline:              baseline,
		Simulated:             simulated,
		InterestSavedKopecks:  baseline.TotalInterestKopecks - simulated.TotalInterestKopecks,
		TotalPaidSavedKopecks: baseline.TotalPaidKopecks - simulated.TotalPaidKopecks,
		MonthsReduced:         baseline.PayoffMonths - simulated.PayoffMonths,
	}, nil
}
