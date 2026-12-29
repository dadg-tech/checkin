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
	warnings, err := s.store.ClaimTokenExpiryWarnings(ctx, now)
	if err != nil {
		return err
	}
	var sendErrors error
	for i, w := range warnings {
		if err := ctx.Err(); err != nil {
			s.releaseTokenExpiryWarnings(warnings[i:])
			return errors.Join(sendErrors, err)
		}
		sendCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		_, sendErr := s.dispatch(sendCtx, w.TelegramID, deliveryMessage{
			Text: tokenExpiryWarningText(w, now), HTML: true, Silent: true,
		})
		cancel()
		if sendErr != nil {
			releaseCtx, cancelRelease := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
			releaseErr := s.store.ReleaseTokenExpiryWarning(releaseCtx, w)
			cancelRelease()
			sendErrors = errors.Join(sendErrors, sendErr, releaseErr)
		}
	}
	return sendErrors
}

func (s *Service) releaseTokenExpiryWarnings(warnings []store.TokenExpiryWarning) {
	if len(warnings) == 0 {
		return
	}
	releaseCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for _, w := range warnings {
		_ = s.store.ReleaseTokenExpiryWarning(releaseCtx, w)
	}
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
