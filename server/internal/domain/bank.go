package domain

import (
	"regexp"
	"strings"
	"time"
	"unicode"
)

const MaxBankItems = 500

// BankItem contains only the purchase fields confirmed in the local preview.
type BankItem struct {
	Fingerprint   string   `json:"fingerprint"`
	Bank          string   `json:"bank"`
	Date          string   `json:"date"`
	Time          string   `json:"time,omitempty"`
	AmountKopecks Kopecks  `json:"amountKopecks"`
	Merchant      string   `json:"merchant"`
	Category      Category `json:"category"`
	OdometerKm    *int64   `json:"odometerKm,omitempty"`
	Remember      bool     `json:"remember,omitempty"`
	LinkExpenseID int64    `json:"linkExpenseId,omitempty"`
}

type BankEntry struct {
	Receipt       bool     `json:"receipt,omitempty"`
	ExpenseID     int64    `json:"expenseId"`
	Date          string   `json:"date"`
	AmountKopecks Kopecks  `json:"amountKopecks"`
	Comment       string   `json:"comment"`
	Category      Category `json:"category"`
	Fingerprint   string   `json:"fingerprint,omitempty"`
	Time          string   `json:"time,omitempty"`
	Merchant      string   `json:"merchant,omitempty"`
	Bank          string   `json:"bank,omitempty"`
}

type BankReconciliation struct {
	Month               string `json:"month"`
	Revision            *int64 `json:"revision"`
	ExistingFingerprint string `json:"existingFingerprint,omitempty"`
}

type BankBatch struct {
	ReconciledMonth string `json:"reconciledMonth,omitempty"`
	ID              int64  `json:"id"`
	CreatedAt       string `json:"createdAt"`
	Imported        int    `json:"imported"`
	Linked          int    `json:"linked"`
}

type BankHistory struct {
	MonthRevisions map[string]int64    `json:"monthRevisions,omitempty"`
	Entries        []BankEntry         `json:"entries"`
	Last           *BankBatch          `json:"last"`
	Rules          map[string]Category `json:"rules"`
}

type BankResult struct {
	Batch   BankBatch `json:"batch"`
	Skipped int       `json:"skipped"`
}

// BankMerchantKey mirrors the local preview's matching of merchant names.
func BankMerchantKey(merchant string) string {
	words := strings.FieldsFunc(strings.ToUpper(merchant), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsNumber(r)
	})
	return strings.ReplaceAll(strings.Join(words, " "), "Ё", "Е")
}

var (
	bankFingerprint = regexp.MustCompile(`^[0-9a-f]{64}$`)
	bankPrivateData = regexp.MustCompile(`(?i)` +
		`(?:[*•●×xх]|МИР|MIR|VISA|MASTERCARD|карт(?:а|ы|е|у|ой)?)[\p{Zs}:№-]*\d{4}|` +
		`(?:\d[\p{Zs}()-]*){10}|(?:баланс|остаток|доступно|на сч[её]те|лимит)[\p{Zs}]*[:\d]|` +
		`(?:код|otp|cvv|cvc|pin|пин)[\p{Zs}:-]*(?:подтверждения|\d{3})|пароль|никому не сообщайте|` +
		`(?:покупка|оплата|списани[ея]|списано).*\d[\p{Zs}]*(?:₽|руб|ru[br])|[\p{Cc}\p{Cf}]`)
)

func ValidateBankItem(item BankItem) error {
	if !bankFingerprint.MatchString(item.Fingerprint) {
		return &ValidationError{"fingerprint", "Некорректный идентификатор операции."}
	}
	switch item.Bank {
	case "tbank", "sber", "alfa", "notice", "vtb", "ozon", "yandex_pay", "raiffeisen":
	default:
		return &ValidationError{"bank", "Неизвестный источник операции."}
	}
	if err := ValidateDate("date", item.Date); err != nil {
		return err
	}
	if item.Time != "" {
		layout := "15:04"
		if len(item.Time) == 8 {
			layout = time.TimeOnly
		}
		if value, err := time.Parse(layout, item.Time); err != nil || value.Format(layout) != item.Time {
			return &ValidationError{"time", "Укажите время в формате ЧЧ:ММ или ЧЧ:ММ:СС."}
		}
	}
	if item.AmountKopecks <= 0 || item.AmountKopecks > 10_000_000_000 {
		return &ValidationError{"amountKopecks", "Сумма покупки должна быть от 0,01 до 100 000 000 ₽."}
	}
	if !item.Category.Valid() {
		return &ValidationError{"category", "Выберите категорию расхода."}
	}
	if err := ValidateLength("merchant", item.Merchant, 120); err != nil {
		return err
	}
	if BankMerchantKey(item.Merchant) == "" || strings.TrimSpace(item.Merchant) != item.Merchant ||
		bankPrivateData.MatchString(item.Merchant) {
		return &ValidationError{"merchant", "Укажите только название продавца без банковских данных."}
	}
	if item.LinkExpenseID < 0 {
		return &ValidationError{"linkExpenseId", "Некорректный номер расхода."}
	}
	if item.OdometerKm != nil {
		if item.LinkExpenseID != 0 {
			return &ValidationError{"odometerKm", "Пробег можно указать при создании нового расхода."}
		}
		return ValidateReading(*item.OdometerKm, item.Date)
	}
	return nil
}

// A bank notification or a mixed-period import cannot establish a monthly mark.
func (r BankReconciliation) Validate(items []BankItem) error {
	if _, err := ParseMonth(r.Month); err != nil {
		return err
	}
	if r.Month > CurrentMonth() {
		return &ValidationError{"month", "Нельзя сверить будущий месяц."}
	}
	if r.Revision == nil || *r.Revision < 0 {
		return &ValidationError{"revision", "Укажите версию журнала для сверки."}
	}
	if len(items) == 0 {
		if !bankFingerprint.MatchString(r.ExistingFingerprint) {
			return &ValidationError{"existingFingerprint", "Укажите уже связанную покупку из выписки."}
		}
		return nil
	}
	if r.ExistingFingerprint != "" {
		return &ValidationError{"existingFingerprint", "Укажите только выбранные операции."}
	}
	for _, item := range items {
		if item.Bank == "notice" || item.Bank != items[0].Bank || !strings.HasPrefix(item.Date, r.Month+"-") {
			return &ValidationError{"items", "Для сверки выберите операции из одной выписки за указанный месяц."}
		}
	}
	return nil
}
