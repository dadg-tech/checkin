package botchat

import (
	"context"
	"errors"
	"log/slog"
	"strconv"
	"strings"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/go-telegram/bot/models"
)

func (s *chatSession) handleRecommendationCallback(ctx context.Context, cb *models.CallbackQuery, data string) {
	token := strings.TrimPrefix(data, "rec:")
	action, token, ok := strings.Cut(token, ":")
	if !ok || token == "" {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Кнопка устарела.")
		return
	}
	if s.readOnly && action != "view" {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, truncateRunes(s.readOnlyNotice(), 200))
		return
	}
	list, err := s.service.Recommendations(ctx, s.clock())
	if err != nil {
		slog.Error("load recommendations", "error", err)
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Не удалось загрузить рекомендации. Попробуйте ещё раз.")
		return
	}
	var rec domain.Recommendation
	found := false
	for _, item := range list.Items {
		if domain.RecommendationToken(item.Key) == token {
			rec, found = item, true
			break
		}
	}
	if !found {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Рекомендация уже неактуальна.")
		return
	}
	messageID := 0
	if cb.Message.Message != nil {
		messageID = cb.Message.Message.ID
	}
	switch action {
	case "view":
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		s.publishAnswer(ctx, messageID, s.recommendationCard(rec, "", true))
	case "done", "snooze", "dismiss":
		recommendationAction := domain.RecommendationAction(action)
		if err := s.service.ActRecommendation(ctx, rec.Key, recommendationAction, s.clock()); err != nil {
			if errors.Is(err, store.ErrNotFound) {
				_ = s.messenger.AnswerCallback(ctx, cb.ID, "Рекомендация уже неактуальна.")
				return
			}
			slog.Error("act on recommendation", "error", err)
			_ = s.messenger.AnswerCallback(ctx, cb.ID, "Не удалось обновить рекомендацию. Попробуйте ещё раз.")
			return
		}
		confirmation := map[domain.RecommendationAction]string{
			domain.RecommendationActionDone:    "Отмечено как выполненное",
			domain.RecommendationActionSnooze:  "Напомню через неделю",
			domain.RecommendationActionDismiss: "Больше не показываю",
		}[recommendationAction]
		_ = s.messenger.AnswerCallback(ctx, cb.ID, confirmation)
		s.publishAnswer(ctx, messageID, s.recommendationCard(rec, confirmation, false))
	default:
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Кнопка устарела.")
	}
}

func (s *chatSession) recommendationCard(rec domain.Recommendation, notice string, actions bool) OutgoingMessage {
	text := "🧭 <b>" + escapeHTML(domain.RecommendationTitleRU(rec)) + "</b>"
	if name := strings.TrimSpace(s.active.Name); name != "" {
		text += "\n<i>" + escapeHTML(name) + "</i>"
	}
	var lines []string
	if reason := domain.RecommendationReasonRU(rec); reason != "" {
		lines = append(lines, escapeHTML(reason))
	}
	if rec.AmountKopecks != nil && *rec.AmountKopecks > 0 {
		lines = append(lines, "Сумма · "+s.formatAmount(*rec.AmountKopecks))
	}
	if len(lines) > 0 {
		text += "\n" + quoteBlock(lines...)
	}
	if notice != "" {
		text += "\n" + quoteBlock(escapeHTML(notice))
	}
	msg := OutgoingMessage{HTML: true, Text: text}
	token := domain.RecommendationToken(rec.Key)
	if actions {
		msg.Buttons = [][]InlineButton{
			{{Text: "Выполнено", CallbackData: "rec:done:" + token}, {Text: "Напомнить позже", CallbackData: "rec:snooze:" + token}},
			{{Text: "Неактуально", CallbackData: "rec:dismiss:" + token}},
		}
	}
	if link := s.recommendationLink(rec); link != "" {
		msg.Buttons = append(msg.Buttons, []InlineButton{appButton("Открыть", link, "")})
	}
	return msg
}

func (s *chatSession) recommendationLink(rec domain.Recommendation) string {
	switch rec.TargetType {
	case "maintenance":
		return s.appLink("maintenance", strconv.FormatInt(rec.TargetID, 10))
	case "tires":
		return s.appActionLink("", "tires")
	case "insurance", "warranty":
		return s.appActionLink("", "passport")
	case "odometer":
		return s.appLink("", "")
	default:
		return s.appLink("", "")
	}
}
