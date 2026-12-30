package botchat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func (s *chatSession) startCarReceipt(ctx context.Context, rawID string) {
	id, err := strconv.ParseInt(rawID, 10, 64)
	car := s.activeCar(domain.CarID(id))
	if err != nil || rawID != strconv.FormatInt(id, 10) || car.ID == 0 {
		s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: "Машина по этой ссылке недоступна. Проверьте аккаунт или откройте /cars."})
		return
	}
	target := *s
	target.useCar(car)
	if !target.carWritable(ctx) {
		s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: target.readOnlyNotice()})
		return
	}
	if !target.allowRubleInput(ctx) {
		return
	}
	if s.active.ID != car.ID {
		if err := s.changeCar(ctx, car.ID); err != nil {
			slog.Error("select telegram car for receipt", "error", err)
			s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: "Не удалось выбрать машину. Откройте ссылку ещё раз."})
			return
		}
		s.useCar(car)
	}
	s.readOnly = false
	s.handleStart(ctx, "receipt")
}

func (s *chatSession) handleStart(ctx context.Context, args string) {
	if !s.readOnly {
		switch strings.ToLower(strings.TrimSpace(args)) {
		case "receipt":
			if !s.allowRubleInput(ctx) {
				return
			}
			msg := OutgoingMessage{
				HTML: true,
				Text: "📄 <b>Чек или фото покупки</b>\n" +
					quoteBlock("Пришлите фото чека или PDF прямо сюда в чат — я распознаю сумму, дату и позиции и сохраню расход в гараж."),
			}
			if link := s.appActionLink("", "receipt"); link != "" {
				msg.Buttons = [][]InlineButton{{appButton("Открыть чек в гараже", link, "primary")}}
			}
			s.reply(ctx, s.state.ChatID, msg)
			return
		case "order":
			if !s.allowRubleInput(ctx) {
				return
			}
			msg := OutgoingMessage{
				HTML: true,
				Text: "🛠 <b>Заказ-наряд из сервиса</b>\n" +
					quoteBlock("Пришлите фото или PDF заказ-наряда прямо в этот чат — я разберу работы, пробег и сумму для сервисной книжки."),
			}
			if link := s.appActionLink("", "order"); link != "" {
				msg.Buttons = [][]InlineButton{{appButton("Загрузить заказ-наряд", link, "primary")}}
			}
			s.reply(ctx, s.state.ChatID, msg)
			return
		case "bank":
			if !s.allowRubleInput(ctx) {
				return
			}
			msg := OutgoingMessage{
				HTML: true,
				Text: "📊 <b>Покупки из банка</b>\n" +
					quoteBlock("Перешлите уведомление Сбера, Т-Банка или Альфа-Банка прямо сюда в чат — или загрузите банковскую выписку в приложении."),
			}
			if link := s.appActionLink("expenses", "bank"); link != "" {
				msg.Buttons = [][]InlineButton{{appButton("Открыть выписку", link, "primary")}}
			}
			s.reply(ctx, s.state.ChatID, msg)
			return
		case "setup":
			msg := OutgoingMessage{
				HTML: true,
				Text: "🛠 <b>Настройка автомобиля</b>\n" +
					quoteBlock("Откройте гараж, чтобы указать марку, пробег и график ТО — это займёт меньше минуты."),
			}
			if link := s.appActionLink("", "setup"); link != "" {
				msg.Buttons = [][]InlineButton{{appButton("Настроить машину", link, "primary")}}
			}
			s.reply(ctx, s.state.ChatID, msg)
			return
		}
	}
	s.showQuery(ctx, overview, 0)
}

func (s *chatSession) handleOdometer(ctx context.Context, chatID int64, raw string, messageID int) {
	today := s.clock().Format(time.DateOnly)
	km, ok := ParseOdometerReading(raw)
	if !ok {
		s.reply(ctx, chatID, OutgoingMessage{
			HTML: true,
			Text: "🛠 <b>Пробег</b>\n" +
				quoteBlock("Укажите пробег целым числом от 1 до 9\u202f999\u202f999 км, например <code>пробег 84 720</code>."),
		})
		return
	}
	reading, car, err := s.telegram.SaveTelegramReading(ctx, chatID, messageID, km, today)
	if err != nil {
		if s.replyFuelOnly(ctx, err) {
			return
		}
		if !errors.Is(err, store.ErrTelegramMessageProcessed) {
			slog.Error("create reading from telegram", "error", err)
			s.reply(ctx, chatID, OutgoingMessage{HTML: true, Text: "🛠 <b>Пробег</b>\n<i>Не удалось записать пробег. Попробуйте ещё раз.</i>"})
		}
		return
	}
	s.reply(ctx, chatID, s.readingSaved(reading, car))
}

func (s *chatSession) sendTemplatePicker(ctx context.Context, chatID int64) {
	if !s.allowRubleInput(ctx) {
		return
	}
	templates, err := s.finance.Templates(ctx)
	if err != nil {
		slog.Error("load templates for telegram", "error", err)
		s.reply(ctx, chatID, OutgoingMessage{HTML: true, Text: "📄 <b>Шаблоны</b>\n<i>Не удалось загрузить шаблоны. Попробуйте ещё раз.</i>"})
		return
	}
	if len(templates) == 0 {
		buttons := [][]InlineButton{{{Text: "Добавить расход", CallbackData: "entry:add"}}}
		if link := s.appLink("", ""); link != "" {
			buttons[0] = append(buttons[0], appButton("Открыть гараж", link, ""))
		}
		s.reply(ctx, chatID, OutgoingMessage{
			HTML:    true,
			Text:    "📄 <b>Шаблоны</b>\n<i>Шаблонов пока нет. Для регулярных трат создайте шаблон в гараже. Разовый расход можно записать здесь.</i>",
			Buttons: buttons,
		})
		return
	}

	if len(templates) > 12 {
		templates = templates[:12]
	}
	buttons := make([][]InlineButton, 0, len(templates)+1)
	for _, t := range templates {
		label := fmt.Sprintf("%s · %s", domain.CategoryLabelRU(t.Category), truncateRunes(t.Name, 32))
		if t.Amount != nil {
			label = fmt.Sprintf("%s · %s", label, s.formatAmount(*t.Amount))
		}
		buttons = append(buttons, []InlineButton{{
			Text:         label,
			CallbackData: fmt.Sprintf("tpl:pick:%d", t.ID),
		}})
	}
	buttons = append(buttons, []InlineButton{{Text: "Закрыть", CallbackData: "tpl:close"}})
	s.reply(ctx, chatID, OutgoingMessage{
		HTML:    true,
		Text:    "📄 <b>Шаблоны</b>\n<i>Выберите шаблон. Перед сохранением можно изменить сумму и дату.</i>",
		Buttons: buttons,
	})
}

func (s *chatSession) pickTemplate(ctx context.Context, chatID, templateID int64) {
	if !s.allowRubleInput(ctx) {
		return
	}
	if s.state.Mode == domain.ChatModeConfirmTemplate {
		var draft ParsedExpense
		if json.Unmarshal([]byte(s.state.DraftJSON), &draft) == nil && (draft.BankNotice || len(draft.ReceiptItems) > 0) {
			s.reply(ctx, chatID, OutgoingMessage{Text: "Сначала сохраните или закройте черновик через /cancel."})
			return
		}
	}
	tpl, err := s.finance.TemplateByID(ctx, templateID)
	if errors.Is(err, store.ErrNotFound) {
		s.reply(ctx, chatID, OutgoingMessage{Text: "Шаблон не найден. Откройте /templates для актуального списка."})
		return
	}
	if err != nil {
		slog.Error("load template for telegram", "error", err)
		s.reply(ctx, chatID, OutgoingMessage{Text: "Не удалось открыть шаблон. Попробуйте ещё раз."})
		return
	}

	state := s.state
	tplID := tpl.ID
	var amount domain.Kopecks
	if tpl.Amount != nil {
		amount = *tpl.Amount
	}
	draft := ParsedExpense{
		Category:     tpl.Category,
		Amount:       amount,
		LitersML:     tpl.LitersML,
		Date:         s.clock().Format(time.DateOnly),
		Comment:      tpl.Comment,
		TemplateID:   &tplID,
		TemplateName: tpl.Name,
	}
	if state.PendingFilePath != nil {
		var receiptDraft ParsedExpense
		if json.Unmarshal([]byte(state.DraftJSON), &receiptDraft) == nil && receiptDraft.TemplateID == nil {
			draft = ApplyTemplateEdit(draft, receiptDraft)
		}
	}
	s.publishExpensePreview(ctx, state, draft, "", 0)
}
