package domain

import (
	"fmt"
	"math"
	"math/big"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

type FineKind string

const (
	FineKindFine FineKind = "fine"
	FineKindToll FineKind = "toll"

	MaxFineAmount     Kopecks = 1_000_000_000_000
	MaxFineUINRunes           = 128
	MaxFineNotesRunes         = 500
)

func (k FineKind) Valid() bool {
	return k == FineKindFine || k == FineKindToll
}

func (k FineKind) LabelRU() string {
	switch k {
	case FineKindFine:
		return "Штраф"
	case FineKindToll:
		return "Пошлина"
	default:
		return string(k)
	}
}

type FineStatus string

const (
	FineUnpaid    FineStatus = "unpaid"
	FinePaid      FineStatus = "paid"
	FineDismissed FineStatus = "dismissed"
)

func (s FineStatus) Valid() bool {
	return s == FineUnpaid || s == FinePaid || s == FineDismissed
}

type Fine struct {
	ID                    int64      `json:"id"`
	Kind                  FineKind   `json:"kind"`
	UIN                   string     `json:"uin"`
	AmountKopecks         Kopecks    `json:"amountKopecks"`
	DiscountAmountKopecks *Kopecks   `json:"discountAmountKopecks"`
	DiscountUntil         *string    `json:"discountUntil"`
	IssuedOn              string     `json:"issuedOn"`
	Status                FineStatus `json:"status"`
	PaidExpenseID         *int64     `json:"paidExpenseId"`
	Notes                 string     `json:"notes"`
	CreatedAt             string     `json:"createdAt"`
	UpdatedAt             string     `json:"updatedAt"`
	DiscountEligible      bool       `json:"discountEligible"`
	DiscountDaysLeft      *int       `json:"discountDaysLeft"`
	PayableKopecks        Kopecks    `json:"payableKopecks"`
}

type FineInput struct {
	Kind                  FineKind `json:"kind"`
	UIN                   string   `json:"uin"`
	AmountKopecks         Kopecks  `json:"amountKopecks"`
	DiscountAmountKopecks *Kopecks `json:"discountAmountKopecks"`
	DiscountUntil         *string  `json:"discountUntil"`
	IssuedOn              string   `json:"issuedOn"`
	Notes                 string   `json:"notes"`
}

func (in *FineInput) Normalize() error {
	in.UIN = strings.TrimSpace(in.UIN)
	in.IssuedOn = strings.TrimSpace(in.IssuedOn)
	in.Notes = strings.TrimSpace(in.Notes)
	if !in.Kind.Valid() {
		return &ValidationError{"kind", "Выберите тип: штраф или пошлина."}
	}
	if in.AmountKopecks <= 0 || in.AmountKopecks > MaxFineAmount {
		return &ValidationError{"amountKopecks", "Укажите сумму в копейках — целое положительное число."}
	}
	if err := ValidateDate("issuedOn", in.IssuedOn); err != nil {
		return err
	}
	if utf8.RuneCountInString(in.UIN) > MaxFineUINRunes {
		return &ValidationError{"uin", fmt.Sprintf("Максимальная длина — %d символов.", MaxFineUINRunes)}
	}
	if utf8.RuneCountInString(in.Notes) > MaxFineNotesRunes {
		return &ValidationError{"notes", fmt.Sprintf("Максимальная длина — %d символов.", MaxFineNotesRunes)}
	}
	if in.DiscountUntil != nil {
		value := strings.TrimSpace(*in.DiscountUntil)
		in.DiscountUntil = &value
		if value == "" {
			in.DiscountUntil = nil
		} else if err := ValidateDate("discountUntil", value); err != nil {
			return err
		} else if value < in.IssuedOn {
			return &ValidationError{"discountUntil", "Срок скидки не может быть раньше даты постановления."}
		}
	}
	if in.DiscountAmountKopecks != nil {
		if *in.DiscountAmountKopecks <= 0 || *in.DiscountAmountKopecks > in.AmountKopecks {
			return &ValidationError{"discountAmountKopecks", "Сумма со скидкой должна быть больше нуля и не превышать полную сумму."}
		}
	}
	if (in.DiscountAmountKopecks == nil) != (in.DiscountUntil == nil) {
		return &ValidationError{"discountUntil", "Укажите одновременно сумму и срок действия скидки."}
	}
	return nil
}

type FineChanges struct {
	Kind                  *FineKind   `json:"kind"`
	UIN                   *string     `json:"uin"`
	AmountKopecks         *Kopecks    `json:"amountKopecks"`
	DiscountAmountKopecks *Kopecks    `json:"discountAmountKopecks"`
	DiscountUntil         *string     `json:"discountUntil"`
	IssuedOn              *string     `json:"issuedOn"`
	Notes                 *string     `json:"notes"`
	Status                *FineStatus `json:"status"`
	ClearDiscount         bool        `json:"clearDiscount"`
}

func (c FineChanges) Empty() bool {
	return c.Kind == nil && c.UIN == nil && c.AmountKopecks == nil && c.DiscountAmountKopecks == nil &&
		c.DiscountUntil == nil && c.IssuedOn == nil && c.Notes == nil && c.Status == nil && !c.ClearDiscount
}

func (c FineChanges) Apply(in *FineInput, status *FineStatus) error {
	if c.Kind != nil {
		in.Kind = *c.Kind
	}
	if c.UIN != nil {
		in.UIN = *c.UIN
	}
	if c.AmountKopecks != nil {
		in.AmountKopecks = *c.AmountKopecks
	}
	if c.ClearDiscount {
		in.DiscountAmountKopecks = nil
		in.DiscountUntil = nil
	} else {
		if c.DiscountAmountKopecks != nil {
			v := *c.DiscountAmountKopecks
			in.DiscountAmountKopecks = &v
		}
		if c.DiscountUntil != nil {
			v := *c.DiscountUntil
			in.DiscountUntil = &v
		}
	}
	if c.IssuedOn != nil {
		in.IssuedOn = *c.IssuedOn
	}
	if c.Notes != nil {
		in.Notes = *c.Notes
	}
	if c.Status != nil {
		if !c.Status.Valid() {
			return &ValidationError{"status", "Выберите статус штрафа."}
		}
		if *c.Status == FinePaid {
			return &ValidationError{"status", "Отметьте оплату через действие «Оплатить»."}
		}
		*status = *c.Status
	}
	return in.Normalize()
}

// FineDiscount describes the payable amount and discount window for one date.
type FineDiscount struct {
	Eligible       bool    `json:"eligible"`
	DaysLeft       *int    `json:"daysLeft"`
	PayableKopecks Kopecks `json:"payableKopecks"`
}

// FineDiscountFor applies the discount only to an unpaid fine on or before
// discountUntil. The final day reports zero days left but stays eligible.
func FineDiscountFor(amount Kopecks, discountAmount *Kopecks, discountUntil *string, status FineStatus, today string) FineDiscount {
	result := FineDiscount{PayableKopecks: amount}
	if discountAmount == nil || discountUntil == nil || ValidateDate("today", today) != nil ||
		ValidateDate("discountUntil", *discountUntil) != nil {
		return result
	}
	days := int(CalendarDaysBetween(today, *discountUntil))
	left := max(days, 0)
	result.DaysLeft = &left
	if status != FineUnpaid || *discountAmount <= 0 || *discountAmount > amount || today > *discountUntil {
		return result
	}
	result.Eligible = true
	result.PayableKopecks = *discountAmount
	return result
}

func (f *Fine) Enrich(today string) {
	discount := FineDiscountFor(f.AmountKopecks, f.DiscountAmountKopecks, f.DiscountUntil, f.Status, today)
	f.DiscountEligible = discount.Eligible
	f.DiscountDaysLeft = discount.DaysLeft
	f.PayableKopecks = discount.PayableKopecks
}

func FineExpenseComment(f Fine, payable Kopecks) string {
	var parts []string
	parts = append(parts, f.Kind.LabelRU())
	if strings.TrimSpace(f.UIN) != "" {
		parts = append(parts, "№ "+strings.TrimSpace(f.UIN))
	}
	if payable < f.AmountKopecks {
		parts = append(parts, "со скидкой")
	}
	return strings.Join(parts, " ")
}

const (
	TransportTaxMinHP      = 30
	TransportTaxMaxHP      = 1500
	DefaultOwnerShipMonths = 12
	DefaultKBMClass        = 3
	MinKBMClass            = 0
	MaxKBMClass            = 13
)

type TransportTaxBracket struct {
	UpToHP           *int  `json:"upToHp"`
	RatePerHpKopecks int64 `json:"ratePerHpKopecks"`
}

type TransportTaxRegion struct {
	Code     string                `json:"code"`
	Label    string                `json:"label"`
	Brackets []TransportTaxBracket `json:"brackets"`
}

func standardTaxBrackets(upTo100, upTo150, upTo200, upTo250, over250 float64) []TransportTaxBracket {
	rate := func(rub float64) int64 { return int64(math.Round(rub * 100)) }
	bracket := func(upTo *int, rub float64) TransportTaxBracket {
		return TransportTaxBracket{UpToHP: upTo, RatePerHpKopecks: rate(rub)}
	}
	return []TransportTaxBracket{
		bracket(new(100), upTo100),
		bracket(new(150), upTo150),
		bracket(new(200), upTo200),
		bracket(new(250), upTo250),
		bracket(nil, over250),
	}
}

func moscowTaxBrackets() []TransportTaxBracket {
	rate := func(rub float64) int64 { return int64(math.Round(rub * 100)) }
	return []TransportTaxBracket{
		{UpToHP: new(100), RatePerHpKopecks: rate(14)},
		{UpToHP: new(125), RatePerHpKopecks: rate(31)},
		{UpToHP: new(150), RatePerHpKopecks: rate(35)},
		{UpToHP: new(175), RatePerHpKopecks: rate(45)},
		{UpToHP: new(200), RatePerHpKopecks: rate(50)},
		{UpToHP: new(225), RatePerHpKopecks: rate(65)},
		{UpToHP: new(250), RatePerHpKopecks: rate(75)},
		{UpToHP: nil, RatePerHpKopecks: rate(150)},
	}
}

var transportTaxRegions = []TransportTaxRegion{
	{Code: "vladivostok", Label: "Владивосток", Brackets: standardTaxBrackets(12, 18, 30, 45, 90)},
	{Code: "volgograd", Label: "Волгоград", Brackets: standardTaxBrackets(9, 15, 24, 36, 72)},
	{Code: "voronezh", Label: "Воронеж", Brackets: standardTaxBrackets(12, 20, 30, 50, 100)},
	{Code: "yekaterinburg", Label: "Екатеринбург", Brackets: standardTaxBrackets(2.5, 9.4, 32.7, 49.6, 99.2)},
	{Code: "irkutsk", Label: "Иркутск", Brackets: standardTaxBrackets(8, 14, 23, 35, 70)},
	{Code: "kazan", Label: "Казань", Brackets: standardTaxBrackets(15, 25, 50, 75, 150)},
	{Code: "kaliningrad", Label: "Калининград", Brackets: standardTaxBrackets(2.5, 15, 35, 50, 100)},
	{Code: "krasnodar", Label: "Краснодар", Brackets: standardTaxBrackets(12, 25, 50, 75, 150)},
	{Code: "krasnoyarsk", Label: "Красноярск", Brackets: standardTaxBrackets(6, 10, 16, 24, 48)},
	{Code: "moscow", Label: "Москва", Brackets: moscowTaxBrackets()},
	{Code: "nizhny-novgorod", Label: "Нижний Новгород", Brackets: standardTaxBrackets(11.4, 22.5, 36.3, 45, 90)},
	{Code: "novosibirsk", Label: "Новосибирск", Brackets: standardTaxBrackets(6, 10, 20, 30, 60)},
	{Code: "omsk", Label: "Омск", Brackets: standardTaxBrackets(6, 10, 20, 30, 60)},
	{Code: "perm", Label: "Пермь", Brackets: standardTaxBrackets(5, 10, 25, 35, 70)},
	{Code: "rostov-on-don", Label: "Ростов-на-Дону", Brackets: standardTaxBrackets(12, 15, 45, 75, 150)},
	{Code: "samara", Label: "Самара", Brackets: standardTaxBrackets(18, 24, 43, 64, 127)},
	{Code: "saint-petersburg", Label: "Санкт-Петербург", Brackets: standardTaxBrackets(24, 35, 50, 75, 150)},
	{Code: "tyumen", Label: "Тюмень", Brackets: standardTaxBrackets(6, 10, 20, 30, 60)},
	{Code: "ufa", Label: "Уфа", Brackets: standardTaxBrackets(10, 20, 35, 50, 100)},
	{Code: "chelyabinsk", Label: "Челябинск", Brackets: standardTaxBrackets(7.7, 14.7, 28.6, 42.9, 85.8)},
	{Code: RFTransportTaxCode, Label: "Россия", Brackets: standardTaxBrackets(2.5, 3.5, 5, 7.5, 15)},
}

const RFTransportTaxCode = "rf"

// TransportTaxRegions returns the built-in regional passenger-car table.
func TransportTaxRegions() []TransportTaxRegion {
	regions := make([]TransportTaxRegion, len(transportTaxRegions))
	for i, region := range transportTaxRegions {
		brackets := make([]TransportTaxBracket, len(region.Brackets))
		for j, bracket := range region.Brackets {
			copyBracket := bracket
			if bracket.UpToHP != nil {
				limit := *bracket.UpToHP
				copyBracket.UpToHP = &limit
			}
			brackets[j] = copyBracket
		}
		region.Brackets = brackets
		regions[i] = region
	}
	return regions
}

func NormalizeRegionCode(code string) string {
	normalized := strings.ToLower(strings.TrimSpace(code))
	switch normalized {
	case "msk":
		normalized = "moscow"
	case "spb":
		normalized = "saint-petersburg"
	case "kzn":
		normalized = "kazan"
	}
	for _, region := range transportTaxRegions {
		if region.Code == normalized {
			return normalized
		}
	}
	return RFTransportTaxCode
}

func FindTransportTaxRegion(code string) TransportTaxRegion {
	normalized := NormalizeRegionCode(code)
	for _, region := range transportTaxRegions {
		if region.Code == normalized {
			return region
		}
	}
	return transportTaxRegions[len(transportTaxRegions)-1]
}

type TransportTaxInput struct {
	RegionCode      string   `json:"regionCode"`
	Horsepower      int      `json:"horsepower"`
	LuxuryCoeff     *float64 `json:"luxuryCoeff"`
	OwnershipMonths *int     `json:"ownershipMonths"`
}

type TransportTaxResult struct {
	RegionCode          string  `json:"regionCode"`
	RegionLabel         string  `json:"regionLabel"`
	Horsepower          int     `json:"horsepower"`
	LuxuryCoeff         float64 `json:"luxuryCoeff"`
	OwnershipMonths     int     `json:"ownershipMonths"`
	RatePerHpKopecks    int64   `json:"ratePerHpKopecks"`
	EstimatedTaxKopecks Kopecks `json:"estimatedTaxKopecks"`
	MonthlyTaxKopecks   Kopecks `json:"monthlyTaxKopecks"`
}

// CalculateTransportTax estimates annual transport tax in kopecks.
// Ownership months are rounded as a fraction of the tax year.
func CalculateTransportTax(in TransportTaxInput) (TransportTaxResult, error) {
	if in.Horsepower < TransportTaxMinHP || in.Horsepower > TransportTaxMaxHP {
		return TransportTaxResult{}, &ValidationError{"horsepower", fmt.Sprintf("Укажите мощность от %d до %d л.с.", TransportTaxMinHP, TransportTaxMaxHP)}
	}
	coeff := 1.0
	if in.LuxuryCoeff != nil {
		coeff = *in.LuxuryCoeff
	}
	if math.IsNaN(coeff) || math.IsInf(coeff, 0) || (coeff != 1 && coeff != 3) {
		return TransportTaxResult{}, &ValidationError{"luxuryCoeff", "Укажите коэффициент роскоши 1 или 3."}
	}
	months := DefaultOwnerShipMonths
	if in.OwnershipMonths != nil {
		months = *in.OwnershipMonths
	}
	if months < 0 || months > 12 {
		return TransportTaxResult{}, &ValidationError{"ownershipMonths", "Укажите количество полных месяцев владения от 0 до 12."}
	}
	region := FindTransportTaxRegion(in.RegionCode)
	var rate int64
	for _, bracket := range region.Brackets {
		if bracket.UpToHP == nil || in.Horsepower <= *bracket.UpToHP {
			rate = bracket.RatePerHpKopecks
			break
		}
	}
	if rate <= 0 {
		return TransportTaxResult{}, &ValidationError{"regionCode", "Не удалось подобрать ставку для региона."}
	}
	estimated, err := transportTaxKopecks(in.Horsepower, rate, coeff, months)
	if err != nil {
		return TransportTaxResult{}, err
	}
	return TransportTaxResult{
		RegionCode:          region.Code,
		RegionLabel:         region.Label,
		Horsepower:          in.Horsepower,
		LuxuryCoeff:         coeff,
		OwnershipMonths:     months,
		RatePerHpKopecks:    rate,
		EstimatedTaxKopecks: estimated,
		MonthlyTaxKopecks:   roundDivideKopecks(int64(estimated), 12),
	}, nil
}

func transportTaxKopecks(horsepower int, rateKopecks int64, luxuryCoeff float64, months int) (Kopecks, error) {
	coeffText := strconv.FormatFloat(luxuryCoeff, 'f', -1, 64)
	coeff, ok := new(big.Rat).SetString(coeffText)
	if !ok {
		return 0, &ValidationError{"luxuryCoeff", "Укажите коэффициент роскоши числом."}
	}
	value := new(big.Rat).SetInt64(int64(horsepower) * rateKopecks)
	value.Mul(value, coeff)
	value.Mul(value, new(big.Rat).SetFrac(big.NewInt(int64(months)), big.NewInt(12)))
	num := new(big.Int).Set(value.Num())
	den := new(big.Int).Set(value.Denom())
	half := new(big.Int).Quo(den, big.NewInt(2))
	num.Add(num, half)
	result := new(big.Int).Quo(num, den)
	if !result.IsInt64() {
		return 0, &ValidationError{"horsepower", "Сумма налога слишком велика."}
	}
	return Kopecks(result.Int64()), nil
}

func roundDivideKopecks(amount int64, divisor int64) Kopecks {
	if amount <= 0 || divisor <= 0 {
		return 0
	}
	return Kopecks((amount + divisor/2) / divisor)
}

type TaxProfileInput struct {
	RegionCode      string   `json:"regionCode"`
	Horsepower      int      `json:"horsepower"`
	LuxuryCoeff     *float64 `json:"luxuryCoeff"`
	OwnershipMonths *int     `json:"ownershipMonths"`
	KBMClass        *int     `json:"kbmClass"`
}

type TaxProfile struct {
	RegionCode          string  `json:"regionCode"`
	RegionLabel         string  `json:"regionLabel"`
	Horsepower          int     `json:"horsepower"`
	LuxuryCoeff         float64 `json:"luxuryCoeff"`
	OwnershipMonths     int     `json:"ownershipMonths"`
	KBMClass            int     `json:"kbmClass"`
	KBMMultiplier       float64 `json:"kbmMultiplier"`
	EstimatedTaxKopecks Kopecks `json:"estimatedTaxKopecks"`
	MonthlyTaxKopecks   Kopecks `json:"monthlyTaxKopecks"`
	UpdatedAt           string  `json:"updatedAt"`
}

func CalculateTaxProfile(in TaxProfileInput) (TaxProfile, error) {
	class := DefaultKBMClass
	if in.KBMClass != nil {
		class = *in.KBMClass
	}
	multiplier, ok := KBMForClass(class)
	if !ok {
		return TaxProfile{}, &ValidationError{"kbmClass", fmt.Sprintf("Укажите класс КБМ от %d до %d или M (%d).", MinKBMClass, MaxKBMClass, KBMClassM)}
	}
	tax, err := CalculateTransportTax(TransportTaxInput{
		RegionCode:      in.RegionCode,
		Horsepower:      in.Horsepower,
		LuxuryCoeff:     in.LuxuryCoeff,
		OwnershipMonths: in.OwnershipMonths,
	})
	if err != nil {
		return TaxProfile{}, err
	}
	return TaxProfile{
		RegionCode:          tax.RegionCode,
		RegionLabel:         tax.RegionLabel,
		Horsepower:          tax.Horsepower,
		LuxuryCoeff:         tax.LuxuryCoeff,
		OwnershipMonths:     tax.OwnershipMonths,
		KBMClass:            class,
		KBMMultiplier:       multiplier,
		EstimatedTaxKopecks: tax.EstimatedTaxKopecks,
		MonthlyTaxKopecks:   tax.MonthlyTaxKopecks,
	}, nil
}

func (p *TaxProfile) Enrich() {
	region := FindTransportTaxRegion(p.RegionCode)
	p.RegionCode = region.Code
	p.RegionLabel = region.Label
	if multiplier, ok := KBMForClass(p.KBMClass); ok {
		p.KBMMultiplier = multiplier
	}
	p.MonthlyTaxKopecks = roundDivideKopecks(int64(p.EstimatedTaxKopecks), 12)
}

// NextTaxDeadlineDate mirrors the December 1 deadline for the previous tax year.
func NextTaxDeadlineDate(today string) string {
	if ValidateDate("today", today) != nil {
		today = Today()
	}
	year := today[:4]
	deadline := year + "-12-01"
	if today <= deadline {
		return deadline
	}
	y, err := strconv.Atoi(year)
	if err != nil {
		return deadline
	}
	return strconv.Itoa(y+1) + "-12-01"
}

func TaxYearForDeadline(deadline string) int {
	if ValidateDate("deadline", deadline) != nil {
		return time.Now().Year() - 1
	}
	y, err := strconv.Atoi(deadline[:4])
	if err != nil {
		return time.Now().Year() - 1
	}
	return y - 1
}

const EstimatedTransportTaxKind = "transport_tax"

type EstimatedObligation struct {
	Key           string  `json:"key"`
	Kind          string  `json:"kind"`
	Title         string  `json:"title"`
	Date          string  `json:"date"`
	AmountKopecks Kopecks `json:"amountKopecks"`
	Source        string  `json:"source"`
	Reason        string  `json:"reason"`
}

func IsTaxPaymentTitle(title string) bool {
	normalized := strings.ToLower(strings.TrimSpace(title))
	if normalized == "" {
		return false
	}
	return strings.Contains(normalized, "налог") || strings.Contains(normalized, "tax")
}

func HasManualTaxSchedule(items []MaintenanceItem, templates []ExpenseTemplate) bool {
	for _, item := range items {
		if !IsTaxPaymentTitle(item.Title) {
			continue
		}
		if item.DueDate != nil || item.EstimatedDueDate != nil || item.IntervalMonths != nil ||
			item.DueOdometerKm != nil || item.IntervalKm != nil {
			return true
		}
	}
	for _, template := range templates {
		if !IsTaxPaymentTitle(template.Name) {
			continue
		}
		if template.RecurrenceKind != "" || template.NextDueDate != nil {
			return true
		}
	}
	return false
}

// assessedTaxYear returns the tax year represented by the current profile.
// The profile's partial ownership months belong only to this year.
func assessedTaxYear(profile *TaxProfile, today string) int {
	reference := today
	if profile != nil && len(profile.UpdatedAt) >= 10 {
		candidate := profile.UpdatedAt[:10]
		if ValidateDate("updatedAt", candidate) == nil {
			reference = candidate
		}
	}
	return TaxYearForDeadline(NextTaxDeadlineDate(reference))
}

func fullYearTaxKopecks(profile *TaxProfile) Kopecks {
	months := DefaultOwnerShipMonths
	luxury := profile.LuxuryCoeff
	if luxury == 0 {
		luxury = 1
	}
	tax, err := CalculateTransportTax(TransportTaxInput{
		RegionCode: profile.RegionCode, Horsepower: profile.Horsepower,
		LuxuryCoeff: &luxury, OwnershipMonths: &months,
	})
	if err != nil {
		return profile.EstimatedTaxKopecks
	}
	return tax.EstimatedTaxKopecks
}

func estimatedTaxObligations(today string, profile *TaxProfile) []EstimatedObligation {
	if profile == nil {
		return nil
	}
	deadline := NextTaxDeadlineDate(today)
	taxYear := TaxYearForDeadline(deadline)
	amount := profile.EstimatedTaxKopecks
	if taxYear != assessedTaxYear(profile, today) {
		amount = fullYearTaxKopecks(profile)
	}
	if amount <= 0 {
		return nil
	}
	return []EstimatedObligation{{
		Key:           "transport_tax:" + deadline,
		Kind:          EstimatedTransportTaxKind,
		Title:         fmt.Sprintf("Транспортный налог за %d год (оценка)", taxYear),
		Date:          deadline,
		AmountKopecks: amount,
		Source:        "estimated",
		Reason:        "estimated",
	}}
}

// BuildEstimatedObligations turns the stored tax profile into an explicit
// yearly obligation unless the owner already scheduled a manual tax payment.
func BuildEstimatedObligations(today string, profile *TaxProfile, items []MaintenanceItem, templates []ExpenseTemplate) []EstimatedObligation {
	if profile == nil || HasManualTaxSchedule(items, templates) {
		return nil
	}
	return estimatedTaxObligations(today, profile)
}

// MonthlyPlanHasScheduledTax reports whether the monthly plan itself will
// include a scheduled tax payment for the current horizon.
func MonthlyPlanHasScheduledTax(today string, items []MaintenanceItem) bool {
	if ValidateDate("today", today) != nil {
		return false
	}
	until := AddCalendarDays(today, MonthlyPlanHorizonDays)
	for _, item := range items {
		if item.Kind != MaintenanceService || item.EstimatedDueDate == nil || !IsTaxPaymentTitle(item.Title) {
			continue
		}
		if *item.EstimatedDueDate >= today && *item.EstimatedDueDate <= until {
			return true
		}
	}
	return false
}

// BuildMonthlyPlanObligations keeps the estimate unless the monthly plan
// actually renders a scheduled tax payment of its own.
func BuildMonthlyPlanObligations(today string, profile *TaxProfile, items []MaintenanceItem) []EstimatedObligation {
	if profile == nil || MonthlyPlanHasScheduledTax(today, items) {
		return nil
	}
	return estimatedTaxObligations(today, profile)
}
