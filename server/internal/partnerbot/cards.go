package partnerbot

import (
	"fmt"
	"slices"
	"strings"

	"checkin/server/internal/domain"
	"checkin/server/internal/pilot"
)

const reportHelp = "После визита отправьте номер, дату, фактическую сумму без покупок в других магазинах, гарантию в месяцах и состав работ. Если гарантии нет, укажите 0.\n/report 42 2026-12-20 2500 6 Заменили масло и фильтр"

const reviseHelp = "До изменения работ отправьте полную новую сумму СТО и новый состав. Исключите покупки в других магазинах. Дождитесь согласия владельца в /requests.\n/revise 42 2800 Замена масла и фильтра"

const declineHelp = "\n\n/decline 42 — отказаться от заявки. Если вас уже выбрали, отменится вся запись, включая доставку."

func help(kind string) string {
	switch kind {
	case "shop":
		return "Укажите номер заявки, срок доставки и её цену. Напишите «проверено», если подтвердили совместимость каждой детали. С новой строки укажите номер позиции, тип, артикул без пробелов и сумму за весь объём. Отправьте одно сообщение на заявку.\n/parts 42 2026-12-19T12:00 300 проверено\n1 оригинал A123 5400\n2 аналог B456 790" + declineHelp
	case "care":
		return "Укажите номер заявки, время, цену для класса машины с учётом скидки, скидку в процентах и число визитов. Для абонемента на месяц укажите полную цену и 4 мойки. Для визита по абонементу укажите 0 0 1.\n/care 42 2026-12-20T15:00 4200 10 4 Комплексная мойка\n\n" + reportHelp + declineHelp
	default:
		return "Укажите номер заявки, свободное время, цену работы с деталями клиента и цену под ключ со всеми материалами. Проверьте совместимость своих деталей. Для недоступного варианта поставьте 0. Опишите состав работ. Выбор владельца подтверждает запись в приложении. Внешнее расписание ведите отдельно.\n/offer 42 2026-12-20T14:30 2500 11900 Замена масла\n\n" +
			"Чтобы выделить стоимость работы внутри цены под ключ, после цен добавьте работа=сумма.\n/offer 42 2026-12-20T14:30 0 40000 работа=10000 С фильтром\n\n" +
			reviseHelp + "\n\n" + reportHelp + declineHelp
	}
}

func itemLine(body *strings.Builder, number int, name string, quantity int64, unit string) {
	if unit == "ml" {
		unit = "мл"
	} else {
		unit = "шт."
	}
	fmt.Fprintf(body, "\n%d. %s · %d %s", number, name, quantity, unit)
}

func card(p pilot.Partner, r pilot.Request) (string, string) {
	var body strings.Builder
	fmt.Fprintf(&body, "№%d · %s\n%s", r.ID, r.Title, r.Vehicle)
	if r.Class != "" {
		fmt.Fprintf(&body, " · %s", r.Class)
	}
	if r.Scope != "" {
		fmt.Fprintf(&body, "\nОбъём работ · %s", r.Scope)
	}
	if r.Note != "" {
		fmt.Fprintf(&body, "\nПожелания клиента · %s", r.Note)
	}
	if r.PassID != 0 {
		body.WriteString("\nВизит по абонементу")
	}
	first := 0
	for i, n := range r.Needs {
		if p.Kind == "shop" && r.Booking != nil {
			break
		}
		qty := n.Quantity
		if p.Kind == "shop" {
			qty -= n.FromStock
			if qty <= 0 {
				continue
			}
		}
		if first == 0 {
			first = i + 1
		}
		itemLine(&body, i+1, n.Name, qty, n.Unit)
	}
	if r.Booking == nil {
		if p.Kind == "shop" && first == 0 {
			return body.String() + "\nЗакупка не требуется.", ""
		}
		if p.Kind == "shop" {
			now := pilot.Now()
			for _, o := range r.Offers {
				if o.Partner.ID == p.ID && o.Slot > now {
					return body.String() + "\nВаше предложение отправлено.", ""
				}
			}
		}
		body.WriteString("\n\nПредложите цену и время по Казани. Подсказка /help")
		switch p.Kind {
		case "shop":
			return body.String() + "\nПодтвердите совместимость только после проверки.", fmt.Sprintf("/parts %d ГГГГ-ММ-ДДTчч:мм доставка проверено\n%d оригинал артикул цена", r.ID, first)
		case "care":
			if r.PassID != 0 {
				return body.String(), fmt.Sprintf("/care %d ГГГГ-ММ-ДДTчч:мм 0 0 1", r.ID)
			}
			return body.String(), fmt.Sprintf("/care %d ГГГГ-ММ-ДДTчч:мм цена скидка визиты", r.ID)
		default:
			return body.String(), fmt.Sprintf("/offer %d ГГГГ-ММ-ДДTчч:мм работа под_ключ", r.ID)
		}
	}
	for _, o := range r.Offers {
		if o.Partner.ID != p.ID {
			continue
		}
		if p.Kind == "shop" {
			if !slices.ContainsFunc(r.Booking.Purchases, func(purchase pilot.Purchase) bool { return purchase.OfferID == o.ID }) {
				continue
			}
			fmt.Fprintf(&body, "\n\nДоставить к %s\n%s", strings.Replace(o.Slot, "T", " ", 1), r.DeliveryTo)
			for _, purchase := range r.Booking.Purchases {
				if purchase.OfferID == o.ID && purchase.Index >= 0 && purchase.Index < len(r.Needs) {
					n := r.Needs[purchase.Index]
					itemLine(&body, purchase.Index+1, purchase.SKU, n.Quantity-n.FromStock, n.Unit)
				}
			}
			break
		}
		if o.ID == r.Booking.OfferID {
			mode, price := "под ключ", o.Turnkey
			if r.Booking.Mode == "basket" || r.Booking.Mode == "original" {
				mode, price = "детали клиента", o.Labor
			}
			if o.Visits == 4 {
				mode = "абонемент на 4 мойки"
			}
			if r.Booking.Mode == "pass" {
				mode = "по абонементу"
			}
			fmt.Fprintf(&body, "\n\nЗапись на %s · %s", strings.Replace(o.Slot, "T", " ", 1), mode)
			if r.Agreement != nil {
				fmt.Fprintf(&body, "\nСогласовано · %s · %s", domain.FormatRublesRU(domain.Kopecks(r.Agreement.Amount)), r.Agreement.Details)
			} else {
				fmt.Fprintf(&body, " · %s", domain.FormatRublesRU(domain.Kopecks(price)))
			}
			break
		}
	}
	if p.Kind == "shop" {
		return body.String(), ""
	}
	if r.Revision != nil {
		fmt.Fprintf(&body, "\nНа согласовании · %s · %s\nДождитесь согласия владельца.", domain.FormatRublesRU(domain.Kopecks(r.Revision.Amount)), r.Revision.Details)
		return body.String(), ""
	}
	if r.State == "reported" {
		return body.String() + "\nВладелец проверяет наряд.", ""
	}
	return body.String() + "\nПосле визита отправьте наряд. Подсказка /help", fmt.Sprintf("/report %d %s сумма гарантия работы", r.ID, pilot.Now()[:10])
}
