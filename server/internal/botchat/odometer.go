package botchat

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"strings"
	"time"

	"checkin/server/internal/ai"
	"checkin/server/internal/domain"
	"checkin/server/internal/intake"
	"checkin/server/internal/photopreview"
	"checkin/server/internal/store"
	"github.com/go-telegram/bot/models"
)

func odometerCaption(caption string) bool {
	switch strings.ToLower(strings.TrimSpace(caption)) {
	case "одометр", "пробег", "приборка", "odo", "odometer":
		return true
	}
	return false
}

func (s *chatSession) handleOdometerPhoto(ctx context.Context, messageID int, text string, explicit bool, photo []byte) bool {
	km, panel := intake.ParseDashboard(text, explicit)
	if !panel {
		return false
	}
	chatID := s.state.ChatID
	if km == 0 {
		claimed, err := s.store.ClaimTelegramMessage(ctx, chatID, messageID)
		if err != nil {
			slog.Warn("record skipped dashboard photo", "error", err)
		} else if !claimed && messageID > 0 {
			return true
		}
		msg := s.odometerManualPrompt()
		if (claimed || messageID <= 0) && s.canUseClubAI() && s.ai.HasVision() {
			preview, err := photopreview.Make(ctx, bytes.NewReader(photo), ai.MaxVisionPhotoBytes)
			if err == nil && len(preview.Data) <= 1<<20 {
				if row := s.ocrAIButton(refineWithAI, pendingOCRAI{action: odometerAI, photo: preview.Data}); row != nil {
					msg.Text += "\nНажатием кнопки вы отправите фото приборки провайдеру ИИ."
					msg.Buttons = append(msg.Buttons, row)
				}
			}
		}
		s.reply(ctx, chatID, msg)
		return true
	}
	reading, car, err := s.telegram.SaveTelegramPhotoReading(ctx, chatID, messageID, km, s.clock().Format(time.DateOnly), !explicit)
	var validation *domain.ValidationError
	switch {
	case errors.Is(err, store.ErrTelegramMessageProcessed), s.replyFuelOnly(ctx, err):
	case errors.As(err, &validation):
		s.reply(ctx, chatID, OutgoingMessage{Text: validation.Message})
	case err != nil:
		slog.Error("save telegram dashboard reading", "error", err)
		s.reply(ctx, chatID, OutgoingMessage{Text: "Не удалось записать пробег. Попробуйте ещё раз."})
	default:
		msg := s.readingSaved(reading, car)
		if reading.ExpenseID != nil {
			msg.Text += "\n<i>Добавил пробег к последней заправке.</i>"
			s.addExpenseLink(&msg, *reading.ExpenseID)
		}
		s.reply(ctx, chatID, msg)
	}
	return true
}

func (s *chatSession) odometerManualPrompt() OutgoingMessage {
	hint := "Не удалось прочитать общий пробег. Пришлите крупный план одометра с подписью «одометр» или напишите <code>пробег 84 720</code>."
	if !s.intakeEngine.CanReadImages() {
		hint = "Распознавание фото сейчас недоступно. Напишите пробег текстом, например <code>пробег 84 720</code>."
	}
	return OutgoingMessage{HTML: true, Text: hint}
}

func (s *chatSession) refineOdometer(ctx context.Context, cb *models.CallbackQuery, token string) {
	if !s.canUseClubAI() || !s.ai.HasVision() {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Уточнение через ИИ недоступно.")
		return
	}
	entry, ok := s.takeOCRAI(odometerAI, token)
	if !ok {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Кнопка устарела. Напишите «пробег 84 720» или пришлите фото ещё раз.")
		return
	}
	_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
	result, _, err := s.ai.ParseOdometerImage(ctx, s.aiScope(), ai.OdometerImageInput{Photo: bytes.NewReader(entry.photo)})
	if err != nil {
		s.replyAIError(ctx, err)
		s.reply(ctx, s.state.ChatID, s.odometerManualPrompt())
		return
	}
	km, date := result.Kilometers(), s.clock().Format(time.DateOnly)
	car, err := s.parking.Car(ctx)
	if err != nil || domain.ValidateReading(km, date) != nil {
		s.reply(ctx, s.state.ChatID, s.odometerManualPrompt())
		return
	}
	row := s.ocrAIButton("Записать пробег", pendingOCRAI{action: odometerConfirm, km: km, date: date})
	if row == nil {
		s.reply(ctx, s.state.ChatID, s.odometerManualPrompt())
		return
	}
	text := "<b>Проверьте пробег</b> · " + escapeHTML(s.active.Name) + "\n" + odometerLabel(km) + " · " + dateLabel(date)
	if result.Warning != "" {
		text += "\n" + escapeHTML(result.Warning)
	}
	if km < car.OdometerKm {
		text += "\n⚠️ Пробег меньше последнего записанного (" + odometerLabel(car.OdometerKm) + ")."
	}
	text += "\nЕсли показание верно, нажмите «Записать пробег». Исправить его можно сообщением <code>пробег 84 720</code>."
	s.publish(ctx, s.state.ChatID, cb.Message.Message.ID, OutgoingMessage{HTML: true, Text: text, Buttons: [][]InlineButton{row}})
}

func (s *chatSession) confirmAIOdometer(ctx context.Context, cb *models.CallbackQuery, token string) {
	if !s.canUseClubAI() {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, clubAIRequired)
		return
	}
	entry, ok := s.takeOCRAI(odometerConfirm, token)
	if !ok {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Кнопка устарела. Напишите «пробег 84 720» или пришлите фото ещё раз.")
		return
	}
	_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
	reading, car, err := s.telegram.SaveTelegramReading(ctx, s.state.ChatID, 0, entry.km, entry.date)
	if err != nil {
		if s.replyFuelOnly(ctx, err) {
			return
		}
		s.reply(ctx, s.state.ChatID, s.odometerManualPrompt())
		return
	}
	s.publish(ctx, s.state.ChatID, cb.Message.Message.ID, s.readingSaved(reading, car))
}
