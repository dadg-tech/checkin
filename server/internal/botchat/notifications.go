package botchat

import (
	"context"
	"log/slog"
	"strings"

	"checkin/server/internal/domain"
	"github.com/go-telegram/bot/models"
)

type notificationOption struct {
	Key   string
	Label string
	Get   func(domain.NotificationSettings) bool
	Patch func(bool) domain.NotificationSettingsPatch
}

var notificationOptions = []notificationOption{
	{
		Key:   "dueSoon",
		Label: "Ближайшие сроки",
		Get:   func(settings domain.NotificationSettings) bool { return settings.DueSoon },
		Patch: func(v bool) domain.NotificationSettingsPatch {
			return domain.NotificationSettingsPatch{DueSoon: &v}
		},
	},
	{
		Key:   "overdue",
		Label: "Просроченные дела",
		Get:   func(settings domain.NotificationSettings) bool { return settings.Overdue },
		Patch: func(v bool) domain.NotificationSettingsPatch {
			return domain.NotificationSettingsPatch{Overdue: &v}
		},
	},
	{
		Key:   "monthlyReport",
		Label: "Ежемесячный отчёт в Telegram",
		Get:   func(settings domain.NotificationSettings) bool { return settings.MonthlyReport },
		Patch: func(v bool) domain.NotificationSettingsPatch {
			return domain.NotificationSettingsPatch{MonthlyReport: &v}
		},
	},
	{
		Key:   "weeklyDigest",
		Label: "Пульс гаража по воскресеньям",
		Get:   func(settings domain.NotificationSettings) bool { return settings.WeeklyDigest },
		Patch: func(v bool) domain.NotificationSettingsPatch {
			return domain.NotificationSettingsPatch{WeeklyDigest: &v}
		},
	},
	{
		Key:   "missedFuel",
		Label: "Подсказки о заправках",
		Get:   func(settings domain.NotificationSettings) bool { return settings.MissedFuel },
		Patch: func(v bool) domain.NotificationSettingsPatch {
			return domain.NotificationSettingsPatch{MissedFuel: &v}
		},
	},
	{
		Key:   "recommendations",
		Label: "Персональные рекомендации",
		Get:   func(settings domain.NotificationSettings) bool { return settings.Recommendations },
		Patch: func(v bool) domain.NotificationSettingsPatch {
			return domain.NotificationSettingsPatch{Recommendations: &v}
		},
	},
}

func notificationOptionByKey(key string) (notificationOption, bool) {
	for _, opt := range notificationOptions {
		if opt.Key == key {
			return opt, true
		}
	}
	return notificationOption{}, false
}

func allNotificationsOffPatch() domain.NotificationSettingsPatch {
	return domain.NotificationSettingsPatch{
		DueSoon:         new(false),
		Overdue:         new(false),
		MonthlyReport:   new(false),
		WeeklyDigest:    new(false),
		MissedFuel:      new(false),
		WeatherAlerts:   new(false),
		Recommendations: new(false),
	}
}

func coreNotificationsPatch() domain.NotificationSettingsPatch {
	// Monthly reports now require an explicit, informed opt-in; "core" must
	// not turn them on as a side effect.
	return domain.NotificationSettingsPatch{
		DueSoon:      new(true),
		Overdue:      new(true),
		WeeklyDigest: new(true),
		MissedFuel:   new(false),
	}
}

func (s *chatSession) notificationsReadOnly() bool {
	return s.access != nil && !s.user.Access.AllowsWrite()
}

func (s *chatSession) notificationsCard(settings domain.NotificationSettings, notice string) OutgoingMessage {
	rows := make([]string, 0, len(notificationOptions))
	for _, opt := range notificationOptions {
		status := "выкл"
		if opt.Get(settings) {
			status = "вкл"
		}
		rows = append(rows, "• "+escapeHTML(opt.Label)+" — <b>"+status+"</b>")
	}
	if settings.WeatherAlerts {
		rows = append(rows, "• Погодные напоминания — <b>вкл</b>")
	}
	allOff := settings == (domain.NotificationSettings{})
	footer := "Действует для всех машин в гараже."
	if notice != "" {
		footer = notice
	} else if allOff {
		footer = "Автоматические уведомления отключены. Разовые напоминания продолжат приходить."
	}
	if s.notificationsReadOnly() {
		footer = s.readOnlyNotice()
	}
	lines := []string{
		"🔔 <b>Уведомления</b>",
		"",
		quoteBlock(rows...),
		"",
		"<i>Ежемесячный отчёт и персональные рекомендации включаются вручную; комментарии к тратам не отправляются.</i>",
		"",
		"<i>" + escapeHTML(footer) + "</i>",
	}
	msg := OutgoingMessage{HTML: true, Text: strings.Join(lines, "\n")}
	if !s.notificationsReadOnly() {
		var buttons [][]InlineButton
		for i := 0; i < len(notificationOptions); i += 2 {
			row := make([]InlineButton, 0, 2)
			for _, opt := range notificationOptions[i:min(i+2, len(notificationOptions))] {
				enabled := opt.Get(settings)
				label := "○ " + opt.Label
				target := "1"
				if enabled {
					label = "✓ " + opt.Label
					target = "0"
				}
				row = append(row, InlineButton{Text: label, CallbackData: "notif:set:" + opt.Key + ":" + target})
			}
			buttons = append(buttons, row)
		}
		if allOff {
			buttons = append(buttons, []InlineButton{{Text: "Включить основные", Style: "primary", CallbackData: "notif:core:on"}})
		} else {
			buttons = append(buttons, []InlineButton{{Text: "Отключить автоматические", CallbackData: "notif:all:off"}})
		}
		msg.Buttons = buttons
	}
	return msg
}

func (s *chatSession) handleNotificationMessage(ctx context.Context, command, phrase string) bool {
	switch {
	case command == "/"+commandNotifications || command == "/notify" || phrase == "уведомления" || phrase == "настройки уведомлений":
		s.showNotifications(ctx)
		return true
	case command == "/"+commandMute || phrase == "отключи уведомления" || phrase == "выключи уведомления" || phrase == "тихий режим" || phrase == "без уведомлений":
		s.setNotifications(ctx, allNotificationsOffPatch(), "Автоматические уведомления отключены. Разовые напоминания продолжат приходить.")
		return true
	case command == "/"+commandUnmute || phrase == "включи уведомления":
		s.setNotifications(ctx, coreNotificationsPatch(), "Основные уведомления включены.")
		return true
	default:
		return false
	}
}

func notificationOffConfirmation(label string) OutgoingMessage {
	return OutgoingMessage{
		HTML: true,
		Text: "🔕 <b>" + escapeHTML(label) + " отключены</b>\n<i>Вернуть можно в /notifications.</i>",
		Buttons: [][]InlineButton{{
			{Text: "Уведомления", CallbackData: "notif:menu"},
		}},
	}
}

func (s *chatSession) showNotifications(ctx context.Context) {
	s.reply(ctx, s.state.ChatID, s.notificationsCard(s.user.Notifications, ""))
}

func (s *chatSession) setNotifications(ctx context.Context, patch domain.NotificationSettingsPatch, notice string) {
	if s.notificationsReadOnly() {
		s.reply(ctx, s.state.ChatID, OutgoingMessage{HTML: true, Text: "🔔 <b>Уведомления</b>\n<i>" + escapeHTML(s.readOnlyNotice()) + "</i>"})
		return
	}
	settings, err := s.store.UpdateNotifications(ctx, s.user.ID, patch)
	if err != nil {
		slog.Error("update telegram notifications", "error", err)
		s.reply(ctx, s.state.ChatID, OutgoingMessage{HTML: true, Text: "🔔 <b>Уведомления</b>\n<i>Не удалось изменить настройки. Попробуйте ещё раз.</i>"})
		return
	}
	s.user.Notifications = settings
	s.reply(ctx, s.state.ChatID, s.notificationsCard(settings, notice))
}

func (s *chatSession) handleNotificationCallback(ctx context.Context, cb *models.CallbackQuery) {
	chatID := s.state.ChatID
	messageID := 0
	if cb.Message.Message != nil {
		messageID = cb.Message.Message.ID
	}
	action := strings.TrimPrefix(cb.Data, "notif:")
	if action == "menu" {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		s.reply(ctx, chatID, s.notificationsCard(s.user.Notifications, ""))
		return
	}
	if s.notificationsReadOnly() {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, truncateRunes(s.readOnlyNotice(), 200))
		return
	}
	switch {
	case strings.HasPrefix(action, "set:"):
		key, rawVal, ok := strings.Cut(strings.TrimPrefix(action, "set:"), ":")
		opt, found := notificationOptionByKey(key)
		if !ok || !found || (rawVal != "0" && rawVal != "1") {
			_ = s.messenger.AnswerCallback(ctx, cb.ID, "Кнопка устарела. Откройте /notifications.")
			return
		}
		enabled := rawVal == "1"
		settings, err := s.store.UpdateNotifications(ctx, s.user.ID, opt.Patch(enabled))
		if err != nil {
			slog.Error("update telegram notification option", "error", err)
			_ = s.messenger.AnswerCallback(ctx, cb.ID, "Не удалось изменить настройки. Попробуйте ещё раз.")
			return
		}
		s.user.Notifications = settings
		if enabled {
			_ = s.messenger.AnswerCallback(ctx, cb.ID, "Включено")
		} else {
			_ = s.messenger.AnswerCallback(ctx, cb.ID, "Отключено")
		}
		s.publish(ctx, chatID, messageID, s.notificationsCard(settings, ""))
	case action == "all:off":
		settings, err := s.store.UpdateNotifications(ctx, s.user.ID, allNotificationsOffPatch())
		if err != nil {
			slog.Error("mute telegram notifications", "error", err)
			_ = s.messenger.AnswerCallback(ctx, cb.ID, "Не удалось изменить настройки. Попробуйте ещё раз.")
			return
		}
		s.user.Notifications = settings
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Автоматические уведомления отключены")
		s.publish(ctx, chatID, messageID, s.notificationsCard(settings, "Автоматические уведомления отключены. Разовые напоминания продолжат приходить."))
	case action == "core:on":
		settings, err := s.store.UpdateNotifications(ctx, s.user.ID, coreNotificationsPatch())
		if err != nil {
			slog.Error("unmute telegram notifications", "error", err)
			_ = s.messenger.AnswerCallback(ctx, cb.ID, "Не удалось изменить настройки. Попробуйте ещё раз.")
			return
		}
		s.user.Notifications = settings
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Основные уведомления включены")
		s.publish(ctx, chatID, messageID, s.notificationsCard(settings, "Основные уведомления включены."))
	case strings.HasPrefix(action, "off:"):
		opt, ok := notificationOptionByKey(strings.TrimPrefix(action, "off:"))
		if !ok {
			_ = s.messenger.AnswerCallback(ctx, cb.ID, "Кнопка устарела. Откройте /notifications.")
			return
		}
		settings, err := s.store.UpdateNotifications(ctx, s.user.ID, opt.Patch(false))
		if err != nil {
			slog.Error("disable telegram notification option", "error", err)
			_ = s.messenger.AnswerCallback(ctx, cb.ID, "Не удалось изменить настройки. Попробуйте ещё раз.")
			return
		}
		s.user.Notifications = settings
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		s.publish(ctx, chatID, messageID, notificationOffConfirmation(opt.Label))
	default:
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Кнопка устарела. Откройте /notifications.")
	}
}
