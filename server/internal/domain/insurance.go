package domain

import (
	"fmt"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

type InsurancePolicyKind string

const (
	InsuranceOSAGO InsurancePolicyKind = "osago"
	InsuranceKASKO InsurancePolicyKind = "kasko"
	InsuranceOther InsurancePolicyKind = "other"

	MaxInsuranceCompanyRunes = 120
	MaxInsuranceNumberRunes  = 80
	MaxInsuranceNotesRunes   = 500
	MaxInsurancePremium      = Kopecks(1_000_000_000_000)
)

func (k InsurancePolicyKind) Valid() bool {
	return k == InsuranceOSAGO || k == InsuranceKASKO || k == InsuranceOther
}

// InsuranceReminderWindow reports the active Telegram reminder before endDate.
// 30, 14 and 3 days are separate sends. A missed day still uses the open window,
// and the day the policy ends still belongs to the 3-day reminder.
func InsuranceReminderWindow(today, endDate string) (daysLeft, lead int, due bool) {
	if ValidateDate("today", today) != nil || ValidateDate("endDate", endDate) != nil || endDate < today {
		return 0, 0, false
	}
	start, _ := time.Parse(time.DateOnly, today)
	end, _ := time.Parse(time.DateOnly, endDate)
	daysLeft = int(end.Sub(start).Hours() / 24)
	switch {
	case daysLeft <= 3:
		return daysLeft, 3, true
	case daysLeft <= 14:
		return daysLeft, 14, true
	case daysLeft <= 30:
		return daysLeft, 30, true
	default:
		return daysLeft, 0, false
	}
}

// InsuranceReminderKey is the outbox identity of one policy window.
// A new end date starts a new cycle, so a renewal can remind again.
func InsuranceReminderKey(policyID int64, lead int, endDate string) string {
	return fmt.Sprintf("insurance:%d:%d:%s", policyID, lead, endDate)
}

func ParseInsuranceReminderKey(key string) (policyID int64, lead int, endDate string, ok bool) {
	parts := strings.Split(key, ":")
	if len(parts) != 4 || parts[0] != "insurance" {
		return 0, 0, "", false
	}
	policyID, err := strconv.ParseInt(parts[1], 10, 64)
	if err != nil || policyID <= 0 {
		return 0, 0, "", false
	}
	lead, err = strconv.Atoi(parts[2])
	if err != nil || (lead != 30 && lead != 14 && lead != 3) {
		return 0, 0, "", false
	}
	if ValidateDate("endDate", parts[3]) != nil {
		return 0, 0, "", false
	}
	return policyID, lead, parts[3], true
}

func (k InsurancePolicyKind) LabelRU() string {
	switch k {
	case InsuranceOSAGO:
		return "ОСАГО"
	case InsuranceKASKO:
		return "КАСКО"
	case InsuranceOther:
		return "Другое"
	default:
		return string(k)
	}
}

type InsurancePolicyInput struct {
	Company        string              `json:"company"`
	PolicyNumber   string              `json:"policyNumber"`
	Kind           InsurancePolicyKind `json:"kind"`
	StartDate      string              `json:"startDate"`
	EndDate        string              `json:"endDate"`
	PremiumKopecks *Kopecks            `json:"premiumKopecks"`
	Notes          string              `json:"notes"`
}

type InsurancePolicy struct {
	InsurancePolicyInput
	ID        int64  `json:"id"`
	CreatedAt string `json:"createdAt"`
	UpdatedAt string `json:"updatedAt"`
}

type InsurancePolicyChanges struct {
	Company        *string
	PolicyNumber   *string
	Kind           *InsurancePolicyKind
	StartDate      *string
	EndDate        *string
	PremiumKopecks *Kopecks
	ClearPremium   bool
	Notes          *string
}

func (p InsurancePolicyChanges) Empty() bool {
	return p.Company == nil && p.PolicyNumber == nil && p.Kind == nil && p.StartDate == nil &&
		p.EndDate == nil && p.PremiumKopecks == nil && !p.ClearPremium && p.Notes == nil
}

func (in *InsurancePolicyInput) Normalize() error {
	in.Company = strings.TrimSpace(in.Company)
	in.PolicyNumber = strings.TrimSpace(in.PolicyNumber)
	in.StartDate = strings.TrimSpace(in.StartDate)
	in.EndDate = strings.TrimSpace(in.EndDate)
	in.Notes = strings.TrimSpace(in.Notes)
	for _, field := range []struct {
		name, value string
		max         int
	}{
		{"company", in.Company, MaxInsuranceCompanyRunes},
		{"policyNumber", in.PolicyNumber, MaxInsuranceNumberRunes},
	} {
		if field.value == "" {
			return &ValidationError{field.name, "Заполните поле."}
		}
		if strings.ContainsFunc(field.value, func(r rune) bool {
			return unicode.IsControl(r) || r == '\u2028' || r == '\u2029'
		}) {
			return &ValidationError{field.name, "Введите текст в одну строку без управляющих символов."}
		}
		if utf8.RuneCountInString(field.value) > field.max {
			return &ValidationError{field.name, fmt.Sprintf("Максимальная длина — %d символов.", field.max)}
		}
	}
	if !in.Kind.Valid() {
		return &ValidationError{"kind", "Выберите тип полиса: ОСАГО, КАСКО или другое."}
	}
	if err := ValidateDate("startDate", in.StartDate); err != nil {
		return err
	}
	if err := ValidateDate("endDate", in.EndDate); err != nil {
		return err
	}
	if in.EndDate < in.StartDate {
		return &ValidationError{"endDate", "Дата окончания не может быть раньше даты начала."}
	}
	if in.PremiumKopecks != nil && (*in.PremiumKopecks <= 0 || *in.PremiumKopecks > MaxInsurancePremium) {
		return &ValidationError{"premiumKopecks", "Укажите стоимость полиса в копейках — целое положительное число."}
	}
	if utf8.RuneCountInString(in.Notes) > MaxInsuranceNotesRunes {
		return &ValidationError{"notes", fmt.Sprintf("Максимальная длина — %d символов.", MaxInsuranceNotesRunes)}
	}
	if strings.ContainsFunc(in.Notes, func(r rune) bool {
		return unicode.IsControl(r) && r != '\n' && r != '\t' || r == '\u2028' || r == '\u2029'
	}) {
		return &ValidationError{"notes", "Уберите управляющие символы из примечания."}
	}
	return nil
}

func (c InsurancePolicyChanges) Apply(in *InsurancePolicyInput) error {
	if c.Company != nil {
		in.Company = *c.Company
	}
	if c.PolicyNumber != nil {
		in.PolicyNumber = *c.PolicyNumber
	}
	if c.Kind != nil {
		in.Kind = *c.Kind
	}
	if c.StartDate != nil {
		in.StartDate = *c.StartDate
	}
	if c.EndDate != nil {
		in.EndDate = *c.EndDate
	}
	if c.ClearPremium && c.PremiumKopecks != nil {
		return &ValidationError{"premiumKopecks", "Передайте новую сумму или очистите стоимость полиса."}
	}
	if c.ClearPremium {
		in.PremiumKopecks = nil
	} else if c.PremiumKopecks != nil {
		v := *c.PremiumKopecks
		in.PremiumKopecks = &v
	}
	if c.Notes != nil {
		in.Notes = *c.Notes
	}
	return in.Normalize()
}

// KBMClassM is the sentinel integer for the Bank of Russia "M" class.
const KBMClassM = -1

// OSAGO bonus-malus classes and the current Bank of Russia premium
// multipliers in hundredths. Class 3 is the initial class; each
// accident-free year moves one class up toward 13.
var kbmHundredths = map[int]int64{
	KBMClassM: 392, 0: 294, 1: 225, 2: 176, 3: 117, 4: 100, 5: 91,
	6: 83, 7: 78, 8: 74, 9: 68, 10: 63, 11: 57, 12: 52, 13: 46,
}

// KBMForClass returns the OSAGO/KASKO bonus-malus multiplier for a driver class.
func KBMForClass(class int) (float64, bool) {
	factor, ok := kbmHundredths[class]
	if !ok {
		return 0, false
	}
	return float64(factor) / 100, true
}

// ApplyKBMToPremium scales a base premium by the class multiplier, rounding
// to the nearest kopeck. KASKO insurers may use the same driving-history scale.
func ApplyKBMToPremium(basePremium Kopecks, class int) (Kopecks, error) {
	if basePremium <= 0 {
		return 0, &ValidationError{"premiumKopecks", "Укажите базовую премию больше нуля."}
	}
	factor, ok := kbmHundredths[class]
	if !ok {
		return 0, &ValidationError{"kbmClass", fmt.Sprintf("Укажите класс КБМ от %d до %d или M (%d).", MinKBMClass, MaxKBMClass, KBMClassM)}
	}
	return Kopecks((int64(basePremium)*factor + 50) / 100), nil
}
