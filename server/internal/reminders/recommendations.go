package reminders

import (
	"context"
	"crypto/rand"
	"fmt"
	"html"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/go-telegram/bot/models"
)

const maxRecommendationDigestItems = 3

func (s *Service) sendRecommendations(ctx context.Context, scope domain.CarScope) error {
	now := s.clock()
	user, err := s.store.User(ctx, scope.UserID)
	if err != nil {
		return err
	}
	if !user.Notifications.Recommendations || user.TelegramID == 0 {
		return nil
	}
	if now.Before(store.WeeklyDigestTime(now)) {
		return nil
	}
	car := s.forCar(scope)
	list, err := car.Recommendations(ctx, now)
	if err != nil || len(list.Items) == 0 {
		return err
	}
	if !store.RecommendationNotificationDue(list, now) {
		return nil
	}
	chosen := make([]domain.Recommendation, 0, maxRecommendationDigestItems)
	for _, rec := range list.Items {
		if !recommendationAllowed(rec, user.Notifications) || !store.RecommendationRepeatDue(rec, now) {
			continue
		}
		chosen = append(chosen, rec)
		if len(chosen) == maxRecommendationDigestItems {
			break
		}
	}
	if len(chosen) == 0 {
		return nil
	}
	currency, err := car.Currency(ctx)
	if err != nil {
		return err
	}
	msg := deliveryMessage{
		Text:   recommendationDigestText(list.CarName, chosen, currency, len(list.Items)-len(chosen)),
		HTML:   true,
		Silent: true,
	}
	if s.pollingEnabled() {
		prefix := "c" + strconv.FormatInt(int64(scope.CarID), 36) + ":"
		for i, rec := range chosen {
			label := strconv.Itoa(i+1) + ". " + shortButtonTitle(domain.RecommendationTitleRU(rec))
			msg.Buttons = append(msg.Buttons, []models.InlineKeyboardButton{{
				Text: label, CallbackData: prefix + "rec:view:" + domain.RecommendationToken(rec.Key),
			}})
		}
	} else if link := s.maintenanceListLink(scope.CarID, ""); link != "" {
		msg.LinkURL = link
		msg.LinkLabel = "Открыть рекомендации"
	}
	sendCtx, cancelSend := context.WithTimeout(ctx, 10*time.Second)
	id, err := s.dispatch(sendCtx, user.TelegramID, msg)
	cancelSend()
	saveCtx, cancelSave := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancelSave()
	if err == nil && id <= 0 {
		err = errMissingMessageID
	}
	if err != nil {
		return err
	}
	keys := make([]string, len(chosen))
	for i, rec := range chosen {
		keys[i] = rec.Key
	}
	if err := car.MarkRecommendationsNotified(saveCtx, keys, now); err != nil {
		return err
	}
	s.store.RecordRetentionNotificationSent(saveCtx, scope.UserID, scope.CarID, store.RetentionRecommendations,
		rand.Text(), keys[0], id, now)
	return nil
}

func recommendationAllowed(rec domain.Recommendation, settings domain.NotificationSettings) bool {
	if !settings.Recommendations {
		return false
	}
	switch rec.Kind {
	case domain.RecommendationOverdue:
		return settings.Overdue
	case domain.RecommendationUpcoming:
		return settings.DueSoon
	case domain.RecommendationStaleMileage, domain.RecommendationFillRhythm:
		return settings.DueSoon || settings.Overdue
	case domain.RecommendationWarranty, domain.RecommendationInsurance:
		return settings.DueSoon
	case domain.RecommendationSeasonal:
		return true
	default:
		return false
	}
}

func recommendationDigestText(carName string, items []domain.Recommendation, currency string, remaining int) string {
	lines := make([]string, 0, len(items))
	for _, rec := range items {
		line := "• <b>" + html.EscapeString(domain.RecommendationTitleRU(rec)) + "</b>"
		if reason := domain.RecommendationReasonRU(rec); reason != "" {
			line += " — " + html.EscapeString(reason)
		}
		if rec.AmountKopecks != nil && *rec.AmountKopecks > 0 {
			line += " · " + formatAmount(*rec.AmountKopecks, currency)
		}
		lines = append(lines, line)
	}
	text := titleCard("🧭", "Персональные рекомендации", carName) + "\n\n<blockquote>" + strings.Join(lines, "\n") + "</blockquote>"
	if remaining > 0 {
		text += fmt.Sprintf("\n\nЕщё рекомендаций · %d", remaining)
	}
	text += "\n\n<i>Нажмите на пункт, чтобы отметить выполнение, отложить или скрыть. Повторные напоминания приходят не чаще раза в неделю.</i>"
	return text
}

func shortButtonTitle(title string) string {
	runes := []rune(strings.TrimSpace(title))
	if len(runes) <= 24 {
		return string(runes)
	}
	return string(runes[:23]) + "…"
}
