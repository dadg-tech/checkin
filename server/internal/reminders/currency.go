package reminders

import (
	"math/big"
	"strings"

	"checkin/server/internal/domain"
)

func currencySymbol(code string) string {
	if domain.LedgerCurrency(code) == "RUB" {
		return "₽"
	}
	return code
}

func formatAmount(amount domain.Kopecks, currency string) string {
	return formatTotal(big.NewInt(int64(amount)), currency)
}

func formatTotal(amount *big.Int, currency string) string {
	return strings.TrimSuffix(domain.FormatRublesTotalRU(amount), " ₽") + " " + currencySymbol(currency)
}
