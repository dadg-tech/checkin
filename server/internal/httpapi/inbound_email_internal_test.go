package httpapi

import (
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/inboundemail"
)

func TestInboundFingerprintStableAcrossMidnightWithoutMessageID(t *testing.T) {
	t.Parallel()
	msg := inboundemail.Message{
		To: "chk-test@in.example.test", From: "noreply@ofd.test", Subject: "Чек",
		Text: "Продавец: Мойка Люкс\nМойка комплексная\nСумма: 1 000 ₽",
	}
	beforeMidnight := inboundemail.Receipt{
		Date: "2026-12-16", AmountKopecks: 100000, Category: domain.Wash, Merchant: "Мойка Люкс",
	}
	afterMidnight := beforeMidnight
	afterMidnight.Date = "2026-12-17"
	first := inboundFingerprint(msg, beforeMidnight, "chk-test")
	second := inboundFingerprint(msg, afterMidnight, "chk-test")
	if first != second {
		t.Fatalf("fingerprint changed across midnight: %s != %s", first, second)
	}
	otherMsg := msg
	otherMsg.Text = "Продавец: Мойка Люкс\nМойка комплексная\nПозиция: B\nСумма: 1 000 ₽"
	if third := inboundFingerprint(otherMsg, beforeMidnight, "chk-test"); third == first {
		t.Fatalf("different body produced the same fingerprint: %s", third)
	}
}
