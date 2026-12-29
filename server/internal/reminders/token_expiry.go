package reminders

import (
	"context"
	"errors"
	"fmt"
	"html"
	"strings"
	"time"

	"checkin/server/internal/store"
)

func (s *Service) sendTokenExpiryWarnings(ctx context.Context, hours Hours) error {
	now := s.clock()
	if hours.wait(now) > 0 {
		return nil
	}
	warnings, err := s.store.DueTokenExpiryWarnings(ctx, now)
	if err != nil {
		return err
	}
	var sendErrors error
	for _, w := range warnings {
		if err := ctx.Err(); err != nil {
			return errors.Join(sendErrors, err)
		}
		err := s.store.DeliverTokenExpiryWarning(ctx, w, now, func(ctx context.Context) error {
			sendCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
			defer cancel()
			_, err := s.dispatch(sendCtx, w.TelegramID, deliveryMessage{
				Text: tokenExpiryWarningText(w, now), HTML: true, Silent: true,
			})
			return err
		})
		sendErrors = errors.Join(sendErrors, err)
	}
	return sendErrors
}

func tokenExpiryKindLabel(kind string) string {
	if strings.EqualFold(kind, "mcp") {
		return "MCP"
	}
	return "автоматизации"
}

func tokenExpiryWarningText(w store.TokenExpiryWarning, now time.Time) string {
	name := strings.TrimSpace(w.Name)
	if name == "" {
		name = "Без названия"
	}
	days := int(w.ExpiresAt.Sub(now).Hours() / 24)
	if w.ExpiresAt.After(now) && w.ExpiresAt.Sub(now)%(24*time.Hour) != 0 {
		days++
	}
	if days < 1 {
		days = 1
	}
	return fmt.Sprintf("🔑 <b>Ключ доступа скоро истечёт</b>\n<i>%s</i>\nКлюч «%s» (%s) истекает %s, через %d дн. Создайте новый в профиле заранее, чтобы подключение не остановилось.",
		html.EscapeString(name), html.EscapeString(w.Name), tokenExpiryKindLabel(w.Kind), w.ExpiresAt.Format(time.DateOnly), days)
}
