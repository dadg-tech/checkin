package reminders

import (
	"fmt"

	"checkin/server/internal/domain"
)

func (s *Service) mileagePrompt(car domain.Car, carCount int) string {
	last := "Последний замер от " + domain.FormatDateRU(*car.OdometerUpdatedAt) + ". "
	if sender, ok := s.sender.(*TelegramSender); ok && sender.pollingDisabled {
		return last + "Обновите пробег в гараже, чтобы уточнить срок ТО."
	}
	if carCount > 1 {
		last += "Выберите «" + car.Name + "» через /cars и пришлите текущий пробег"
	} else {
		last += "Для расчёта ТО пришлите текущий пробег"
	}
	return last + ", например «пробег 84 720»."
}

func daysLabel(days int64) string {
	unit := "дней"
	if days%100 < 11 || days%100 > 14 {
		switch days % 10 {
		case 1:
			unit = "день"
		case 2, 3, 4:
			unit = "дня"
		}
	}
	return fmt.Sprintf("%d %s", days, unit)
}
