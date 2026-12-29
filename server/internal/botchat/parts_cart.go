package botchat

import (
	"context"
	"crypto/sha256"
	"fmt"
	"log/slog"
	"strings"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func (s *chatSession) importPartsCart(ctx context.Context, text string, messageID int) {
	if !s.requireCar(ctx, messageID) {
		return
	}
	reply := func(text string) {
		s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: text, HTML: true, ReplyTo: messageID})
	}
	if s.readOnly {
		reply(escapeHTML(s.readOnlyNotice()))
		return
	}
	if s.active.AccessRole != domain.RoleOwner {
		reply("Импортировать детали в план покупки может только владелец машины.")
		return
	}

	cart := domain.ParsePartsCart(text)
	var saved, failed, omitted int
	var summary strings.Builder
	seen := make(map[string]bool)
	for _, item := range cart.Items {
		if item.SKU == "" {
			omitted++
			continue
		}
		input := store.PartCandidateInput{
			Zone: item.Zone, Name: item.Name, Manufacturer: item.Manufacturer,
			SKU: item.SKU, PurchaseURL: item.PurchaseURL,
		}
		id := cartCandidateID(input)
		if seen[id] {
			continue
		}
		seen[id] = true
		if err := s.service.SaveImportedPartCandidate(ctx, id, input); err != nil {
			slog.Warn("save telegram cart part", "error", err)
			failed++
			continue
		}
		saved++
		code := strings.TrimSpace(item.Manufacturer + " " + item.SKU)
		line := "\n• " + escapeHTML(item.Name) + " · <code>" + escapeHTML(code) + "</code>"
		// Keep room for the headings and counters below Telegram's message limit.
		if summary.Len()+len(line) <= 3200 {
			summary.WriteString(line)
		}
	}
	if saved == 0 && failed == 0 {
		reply("Не нашёл деталей с артикулом. Пришлите <code>/parts</code> и скопированный текст корзины или заказа.")
		return
	}
	message := fmt.Sprintf("<b>Деталей в плане покупки: %d</b>%s", saved, summary.String())
	if omitted > 0 {
		message += fmt.Sprintf("\nСтрок с деталями без артикула: %d.", omitted)
	}
	if failed > 0 {
		message += fmt.Sprintf("\nНе удалось сохранить: %d. Повторите команду, чтобы сохранить оставшиеся детали.", failed)
	} else if err := s.store.SkipTelegramMessage(ctx, s.state.ChatID, messageID); err != nil {
		slog.Warn("record telegram parts command", "error", err)
	}
	reply(message)
}

func cartCandidateID(input store.PartCandidateInput) string {
	key := strings.Join([]string{string(input.Zone), strings.ToLower(input.Name), input.Manufacturer, input.SKU}, "\x00")
	sum := sha256.Sum256([]byte(key))
	sum[6] = (sum[6] & 0x0f) | 0x80
	sum[8] = (sum[8] & 0x3f) | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", sum[:4], sum[4:6], sum[6:8], sum[8:10], sum[10:16])
}
