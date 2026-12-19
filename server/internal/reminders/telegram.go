package reminders

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"

	"checkin/server/internal/domain"
	"github.com/go-telegram/bot"
	"github.com/go-telegram/bot/models"
)

// SetPollingEnabled configures interactive controls before the service starts.
func (s *TelegramSender) SetPollingEnabled(enabled bool) {
	s.pollingDisabled = !enabled
}

// SendReminder keeps external plain-text callers (such as the pilot command)
// free of HTML parse failures.
func (s *TelegramSender) SendReminder(ctx context.Context, chatID int64, text, linkURL string) (int64, error) {
	return s.sendDelivery(ctx, chatID, deliveryMessage{Text: text, LinkURL: linkURL})
}

func (s *TelegramSender) SendMaintenanceReminder(ctx context.Context, chatID int64, text, linkURL string, carID domain.CarID, item domain.MaintenanceItem, organize bool) (int64, error) {
	msg := deliveryMessage{Text: text, LinkURL: linkURL}
	if organize {
		msg.LinkLabel = "Организовать ТО"
	}
	if !s.pollingDisabled {
		prefix := "c" + strconv.FormatInt(int64(carID), 36) + ":"
		msg.Buttons = [][]models.InlineKeyboardButton{
			{
				{Text: "Выполнено", CallbackData: prefix + domain.TaskCallback("done", item)},
				{Text: "Напомнить позже", CallbackData: prefix + domain.TaskCallback("later", item)},
			},
			{weekSnoozeButton(carID)},
		}
	}
	return s.sendDelivery(ctx, chatID, msg)
}

func linkButton(label, link string) models.InlineKeyboardButton {
	button := models.InlineKeyboardButton{Text: label}
	if strings.HasPrefix(link, "https://") {
		button.WebApp = &models.WebAppInfo{URL: link}
	} else {
		button.URL = link
	}
	return button
}

func (s *TelegramSender) sendDelivery(ctx context.Context, chatID int64, msg deliveryMessage) (int64, error) {
	params := &bot.SendMessageParams{ChatID: chatID, Text: msg.Text}
	if msg.HTML {
		params.ParseMode = models.ParseModeHTML
	}
	if msg.Silent {
		params.DisableNotification = true
	}
	buttons := append([][]models.InlineKeyboardButton(nil), msg.Buttons...)
	if msg.LinkURL != "" {
		label := "Открыть дело"
		if msg.LinkLabel != "" {
			label = msg.LinkLabel
		}
		buttons = append(buttons, []models.InlineKeyboardButton{linkButton(label, msg.LinkURL)})
	}
	if len(buttons) > 0 {
		params.ReplyMarkup = &models.InlineKeyboardMarkup{InlineKeyboard: buttons}
	}
	message, err := s.bot.SendMessage(ctx, params)
	var transportErr *url.Error
	if errors.As(err, &transportErr) {
		// Telegram API URLs contain the bot token.
		return 0, fmt.Errorf("telegram sendMessage transport: %w", transportErr.Err)
	}
	if err != nil {
		return 0, err
	}
	return int64(message.ID), nil
}
