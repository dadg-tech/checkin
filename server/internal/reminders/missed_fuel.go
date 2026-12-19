package reminders

import (
	"context"
	"crypto/rand"
	"errors"
	"strconv"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/go-telegram/bot/models"
)

func (s *Service) sendMissedFuel(ctx context.Context, scope domain.CarScope, hours Hours) error {
	sender, ok := s.sender.(*TelegramSender)
	if !ok || sender.pollingDisabled {
		return nil
	}
	// Delivery of earlier cars' reminders may have consumed the rest of the window.
	now := s.clock()
	if hours.wait(now) > 0 {
		return nil
	}
	car := s.store.ForCar(scope)
	currency, err := car.Currency(ctx)
	if err != nil || currency != "RUB" {
		return err
	}
	r, err := car.ClaimMissedFuel(ctx, now)
	if err != nil || r == nil {
		return err
	}
	sendCtx, cancelSend := context.WithTimeout(ctx, 10*time.Second)
	id, err := sender.sendMissedFuel(sendCtx, scope.CarID, r)
	cancelSend()
	saveCtx, cancelSave := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancelSave()
	if err != nil {
		return errors.Join(err, car.FinishMissedFuel(saveCtx, r.ID, nil))
	}
	if err := car.FinishMissedFuel(saveCtx, r.ID, &id); err != nil {
		return err
	}
	s.store.RecordRetentionNotificationSent(saveCtx, scope.UserID, scope.CarID, store.RetentionMissedFuel,
		rand.Text(), strconv.FormatInt(r.ID, 10), id, s.clock())
	return nil
}

func (s *TelegramSender) sendMissedFuel(ctx context.Context, carID domain.CarID, r *store.MissedFuelReminder) (int64, error) {
	amount := domain.FormatRublesRU(r.Amount)
	button := func(label, action string) models.InlineKeyboardButton {
		data := "c" + strconv.FormatInt(int64(carID), 36) + ":fuelgap:" + action + ":" + strconv.FormatInt(r.ID, 36)
		return models.InlineKeyboardButton{Text: label, CallbackData: data}
	}
	return s.sendDelivery(ctx, r.TelegramID, deliveryMessage{
		Text:   missedFuelText(r),
		HTML:   true,
		Silent: true,
		Buttons: [][]models.InlineKeyboardButton{
			{button("Записать "+amount, "save")},
			{button("Другая сумма", "other"), button("Не было", "no")},
			{{Text: "Отключить подсказки", CallbackData: "notif:off:missedFuel"}},
		},
	})
}
