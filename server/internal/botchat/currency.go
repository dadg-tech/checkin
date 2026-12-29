package botchat

import (
	"context"
	"math/big"
	"strings"

	"checkin/server/internal/domain"
)

const expenseInApp = "Откройте расходы этой машины в приложении и укажите сумму и валюту."

func rubleInputError(ctx context.Context, car interface {
	Currency(context.Context) (string, error)
}) error {
	currency, err := car.Currency(ctx)
	if err != nil {
		return err
	}
	if currency != "RUB" {
		return &domain.ValidationError{Field: "currency", Message: expenseInApp}
	}
	return nil
}

func (s *chatSession) allowRubleInput(ctx context.Context) bool {
	if domain.LedgerCurrency(s.active.Currency) == "RUB" {
		return true
	}
	msg := OutgoingMessage{Text: expenseInApp}
	if link := s.appLink("expenses", ""); link != "" {
		msg.Buttons = [][]InlineButton{{appButton("Открыть расходы", link, "primary")}}
	}
	s.reply(ctx, s.state.ChatID, msg)
	return false
}

func (s *chatSession) allowRubleCallback(ctx context.Context, callbackID string) bool {
	if domain.LedgerCurrency(s.active.Currency) == "RUB" {
		return true
	}
	_ = s.messenger.AnswerCallback(ctx, callbackID, expenseInApp)
	return false
}

func moneySuffix(currency string) string {
	if domain.LedgerCurrency(currency) == "RUB" {
		return " ₽"
	}
	return " " + currency
}

func formatLedgerAmount(amount domain.Kopecks, currency string) string {
	return strings.TrimSuffix(domain.FormatRublesRU(amount), " ₽") + moneySuffix(currency)
}

func formatLedgerTotal(amount *big.Int, currency string) string {
	return strings.TrimSuffix(domain.FormatRublesTotalRU(amount), " ₽") + moneySuffix(currency)
}

func (s *chatSession) formatAmount(amount domain.Kopecks) string {
	return formatLedgerAmount(amount, s.active.Currency)
}

func (s *chatSession) formatTotal(amount *big.Int) string {
	return formatLedgerTotal(amount, s.active.Currency)
}

func intakeHasMoney(data domain.IntakeData) bool {
	if data.Amount != 0 || data.IsItemizedReceipt() {
		return true
	}
	for _, work := range data.Works {
		if work.Amount != nil {
			return true
		}
	}
	for _, part := range data.Parts {
		if part.Amount != nil {
			return true
		}
	}
	return false
}
