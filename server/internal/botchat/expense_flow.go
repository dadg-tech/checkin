package botchat

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"checkin/server/internal/app/expenses"
	"checkin/server/internal/domain"
	"checkin/server/internal/intake"
	"checkin/server/internal/store"
)

func (s *chatSession) handleEntryText(ctx context.Context, text string, messageID int) {
	s.handleEntryTextAt(ctx, text, messageID, s.clock(), false)
}

func (s *chatSession) handleEntryTextAt(ctx context.Context, text string, messageID int, now time.Time, forwarded bool) {
	if !s.allowRubleInput(ctx) {
		return
	}
	if _, pending := s.forwardDraft(); pending {
		s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: "Подтвердите пересылку кнопкой или закройте её через /cancel."})
		return
	}
	state := s.state
	if state.Mode == domain.ChatModeConfirmTemplate {
		switch chatPhrase(text) {
		case "сохранить", "да", "ок", "ok":
			s.confirmPreview(ctx, messageID)
			return
		}
	}

	if qr, ok := parsePastedReceiptQR(text); ok {
		if s.state.Mode != domain.ChatModeIdle {
			s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: "Сейчас открыт черновик расхода. Сохраните его или закройте через /cancel, затем пришлите QR-код ещё раз."})
			return
		}
		incoming := ParsedExpense{Amount: *qr.AmountKopecks, Date: *qr.Date, Source: domain.QR}
		s.publishExpensePreview(ctx, s.state, incoming, "", messageID)
		return
	}
	today := now.Format(time.DateOnly)
	incoming := ParseQuickExpense(text, today)
	if forwarded && incoming.Date == "" {
		incoming.Date = today
	}
	if incoming.DirectFuel || incoming.FuelHold {
		s.applyExpenseInput(ctx, incoming, messageID)
		return
	}
	amountOnly := incoming.Amount > 0 && !incoming.Category.Valid() && incoming.Comment == ""
	if !amountOnly {
		parsed := intake.ParseLocal(text, domain.Manual, now)
		if parsed.IsItemizedReceipt() || (s.intakeEngine != nil && state.Mode == domain.ChatModeIdle && useStructuredEntry(incoming, parsed)) {
			s.saveIntake(ctx, state.ChatID, messageID, parsed, nil)
			return
		}
	}

	s.applyExpenseInput(ctx, incoming, messageID)
}

func (s *chatSession) applyExpenseInput(ctx context.Context, incoming ParsedExpense, messageID int) {
	state := s.state
	if state.Mode != domain.ChatModeIdle {
		var current ParsedExpense
		_ = json.Unmarshal([]byte(state.DraftJSON), &current)
		if state.Mode == domain.ChatModeConfirmTemplate {
			if len(current.ReceiptItems) > 0 {
				s.publishExpensePreview(ctx, state, current, "Выберите действие с чеком.", messageID)
				return
			}
			if current.BankNotice && (incoming.Comment != "" || incoming.Amount > 0 && incoming.Category.Valid() && incoming.LitersML == nil) {
				s.bankReply(ctx, messageID, OutgoingMessage{Text: "Чтобы изменить покупку, укажите сумму, дату, литры или выберите категорию кнопкой. Для новой записи закройте черновик через /cancel."})
				return
			}
			s.publishExpensePreview(ctx, state, ApplyTemplateEdit(current, incoming), "", messageID)
			return
		}
		incoming = MergeDraft(current, incoming)
	}
	s.processDraft(ctx, state, incoming, messageID)
}

func useStructuredEntry(quick ParsedExpense, parsed domain.IntakeData) bool {
	switch {
	case parsed.IsItemizedReceipt():
		return true
	case !intake.Confident(parsed):
		return false
	case len(parsed.Works) > 0 || len(parsed.Parts) > 0:
		return true
	case parsed.Amount == 0:
		return parsed.OdometerKm != nil && !quick.Category.Valid()
	case !parsed.Category.Valid():
		return false
	default:
		return quick.Amount == 0 || !quick.Category.Valid() || (parsed.OdometerKm != nil && quick.OdometerKm == nil)
	}
}

func (s *chatSession) beginExpense(ctx context.Context, messageID int) {
	if !s.allowRubleInput(ctx) {
		return
	}
	state := s.state
	var draft ParsedExpense
	_ = json.Unmarshal([]byte(state.DraftJSON), &draft)
	draft.PromptMessageID = 0
	if state.Mode == domain.ChatModeConfirmTemplate {
		s.publishExpensePreview(ctx, state, draft, "", messageID)
		return
	}
	s.showEntryDraft(ctx, state, draft, messageID)
}

func (s *chatSession) processDraft(ctx context.Context, state domain.TelegramChatState, draft ParsedExpense, messageID int) bool {
	if draft.Amount > 0 && draft.Category.Valid() {
		return s.saveDraft(ctx, state, draft, messageID)
	}
	if draft.Amount == 0 && draft.Category == "" && state.Mode == domain.ChatModeIdle {
		s.sendExamples(ctx, "Не понял, что записать.")
		return false
	}
	return s.showEntryDraft(ctx, state, draft, messageID)
}

func (s *chatSession) showEntryDraft(ctx context.Context, state domain.TelegramChatState, draft ParsedExpense, messageID int) bool {
	if !s.allowRubleInput(ctx) {
		return false
	}
	if state.Mode == domain.ChatModeIdle {
		state.Mode = domain.ChatModeClarifyExpense
	}
	draft.PreviewID = rand.Text()[:16]
	if !s.savePreview(ctx, &state, &draft, messageID) {
		return false
	}
	prefix := "entry:" + draft.PreviewID + ":"
	msg := OutgoingMessage{HTML: true}
	if state.Mode == domain.ChatModePendingPhoto {
		msg = s.receiptPrompt(ctx, draft, prefix)
	} else {
		switch {
		case draft.Category.Valid():
			header := "📄 <b>" + domain.CategoryLabelRU(draft.Category) + "</b>"
			var metrics []string
			if draft.LitersML != nil {
				metrics = append(metrics, litersLabel(draft.LitersML))
			}
			if draft.OdometerKm != nil {
				metrics = append(metrics, odometerLabel(*draft.OdometerKm))
			}
			msg.Text = header
			if len(metrics) > 0 {
				msg.Text += " · " + strings.Join(metrics, " · ")
			}
			msg.Text += "\n" + quoteBlock("Уточните сумму в рублях. Можно с копейками, например <code>950,50</code>.")
		case draft.Amount > 0:
			msg.Text = "📄 <b>" + s.formatAmount(draft.Amount) + "</b>\n" +
				quoteBlock("Выберите категорию, и я запишу расход.")
			msg.Buttons = categoryButtons(prefix + "cat:")
		default:
			msg.Text = "📄 <b>Новый расход</b>\n" +
				quoteBlock("За что заплатили? Выберите категорию или напишите сразу с суммой, например <code>мойка 900</code>.")
			msg.Buttons = categoryButtons(prefix + "cat:")
		}
	}
	if len(s.cars) > 1 {
		msg.Text = "<i>" + escapeHTML(s.active.Name) + "</i>\n" + msg.Text
	}
	msg.Buttons = append(msg.Buttons, []InlineButton{{Text: "Отмена", CallbackData: prefix + "cancel"}})
	s.publishPreview(ctx, state, draft, msg)
	return true
}

func (s *chatSession) saveDraft(ctx context.Context, state domain.TelegramChatState, draft ParsedExpense, messageID int) bool {
	if !s.allowRubleInput(ctx) {
		return false
	}
	date := draft.Date
	if date == "" {
		date = s.clock().Format(time.DateOnly)
	}
	if draft.BankNotice || state.PendingFilePath != nil {
		id, _, err := s.matchingExpense(ctx, date, draft.Amount)
		if err != nil {
			return false
		}
		if id != 0 && id != draft.DuplicateID {
			return s.publishExpensePreview(ctx, state, draft, "", messageID)
		}
	}
	var receipt *domain.Attachment
	if state.PendingFilePath != nil {
		file := pendingAttachment(state)
		receipt = &file
	}
	flow := expenseFlow(draft, messageID)
	ctx = s.startExpenseTracking(ctx, flow)
	var next *ParsedExpense
	var nextState domain.TelegramChatState
	var nextStateArg *domain.TelegramChatState
	if len(draft.Queued) > 0 {
		queued := draft.Queued[0]
		queued.Queued = draft.Queued[1:]
		next = &queued
		nextState = prepareQueuedExpenseDraft(state, next)
		nextStateArg = &nextState
	}
	cmd := expenses.Command{
		Draft:      telegramExpenseDraft(date, draft, receipt != nil),
		Key:        draft.TemplateKey,
		TemplateID: draft.TemplateID,
	}
	// Telegram attaches the pending file in the message/state transaction,
	// including button confirmations that have no template key.
	attempted := false
	created, _, err := expenses.CreateExpense(ctx, cmd, func(ctx context.Context, expense domain.Expense) (domain.Expense, bool, error) {
		attempted = true
		return s.finance.SaveTelegramExpenseWithStatus(ctx, state, messageID, expense, cmd.Key, cmd.TemplateID, receipt, nextStateArg)
	})
	if err != nil {
		if !attempted {
			s.trackRetention(ctx, store.RetentionExpenseSaveFailed, flow, "")
			s.reply(ctx, state.ChatID, OutgoingMessage{Text: "Проверьте данные. " + err.Error()})
			return false
		}
		if !errors.Is(err, store.ErrTelegramMessageProcessed) {
			s.trackRetention(ctx, store.RetentionExpenseSaveFailed, flow, "")
			if s.replyFuelOnly(ctx, err) {
				return false
			}
			if s.replyMediaQuota(ctx, err) {
				return false
			}
			slog.Error("create expense from telegram", "error", err)
			s.reply(ctx, state.ChatID, OutgoingMessage{Text: "Не удалось сохранить расход. Попробуйте ещё раз."})
		}
		return false
	}

	s.publish(ctx, state.ChatID, draft.PromptMessageID, s.expenseSaved(ctx, created))
	if next != nil {
		nextState.LastExpenseID = &created.ID
		nextState.LastAttachmentID = nil
		nextState.LastIntakeBatchID = nil
		s.trackRetention(ctx, store.RetentionExpenseStarted, next.AnalyticsID, "")
		msg := s.expensePreview(ctx, nextState, *next, "")
		s.publishPreview(ctx, nextState, *next, msg)
	}
	return true
}

func prepareQueuedExpenseDraft(state domain.TelegramChatState, draft *ParsedExpense) domain.TelegramChatState {
	if draft.TemplateKey == "" {
		draft.TemplateKey = "telegram-template:" + rand.Text()
	}
	draft.PreviewID = rand.Text()[:16]
	draft.AnalyticsID = expenseFlow(*draft, 0)
	draft.PromptMessageID = 0
	raw, _ := json.Marshal(*draft)
	next := state.WithoutDraft()
	next.Mode = domain.ChatModeConfirmTemplate
	next.DraftJSON = string(raw)
	return next
}

func expenseDraftComment(place, comment string) string {
	place, comment = strings.TrimSpace(place), strings.TrimSpace(comment)
	if place == "" {
		return comment
	}
	if comment == "" {
		return place
	}
	if strings.Contains(strings.ToLower(comment), strings.ToLower(place)) {
		return comment
	}
	combined := place + " · " + comment
	if runes := []rune(combined); len(runes) > 500 {
		combined = string(runes[:500])
	}
	return combined
}

func telegramExpenseDraft(date string, draft ParsedExpense, hasReceipt bool) expenses.Draft {
	return expenses.Draft{DefaultDate: date, Apply: func(expense *domain.Expense) error {
		expense.Category, expense.Amount = draft.Category, draft.Amount
		expense.Comment = expenseDraftComment(draft.Place, draft.Comment)
		expense.LitersML, expense.OdometerKm = draft.LitersML, draft.OdometerKm
		if draft.BankNotice {
			expense.IsFullTank = draft.FullTank
			expense.Source = domain.Notice
		}
		if draft.Source == domain.QR && draft.Category == domain.Fuel {
			if draft.FullTank {
				expense.IsFullTank, expense.TankStatus = true, domain.TankFull
			} else {
				expense.IsFullTank, expense.TankStatus = false, domain.TankUnknown
			}
		}
		if draft.Source == domain.Voice {
			expense.Source = domain.Voice
			if draft.Category == domain.Fuel {
				expense.IsFullTank, expense.TankStatus = draft.FullTank, domain.TankPartial
				if draft.FullTank {
					expense.TankStatus = domain.TankFull
				}
			}
		}

		if draft.Source == domain.QR {
			expense.Source = domain.QR
		} else if hasReceipt {
			expense.Source = domain.Photo
		}
		return domain.PrepareExpense(expense)
	}}
}

func pendingAttachment(state domain.TelegramChatState) domain.Attachment {
	return domain.Attachment{
		FilePath:     *state.PendingFilePath,
		OriginalName: derefStr(state.PendingFileName, "receipt.jpg"),
		ContentType:  derefStr(state.PendingContentType, "image/jpeg"),
		SizeBytes:    derefInt64(state.PendingSizeBytes, 1),
	}
}

func (s *chatSession) attachPendingFile(ctx context.Context, state domain.TelegramChatState, target string, id int64, promptID int) {
	file := pendingAttachment(state)
	var exp domain.Expense
	var logItem domain.ServiceLog
	var err error
	if target == "exp" {
		file.ExpenseID = &id
		exp, err = s.finance.ExpenseByID(ctx, id)
	} else {
		file.ServiceLogID = &id
		logItem, err = s.service.ServiceLogByID(ctx, id)
	}
	if err != nil {
		s.reply(ctx, state.ChatID, OutgoingMessage{Text: "Запись не найдена. Выберите другую или создайте расход."})
		return
	}
	att, err := s.telegram.AttachTelegramFile(ctx, state, file)
	if err != nil {
		if s.replyFuelOnly(ctx, err) {
			return
		}
		if s.replyMediaQuota(ctx, err) {
			return
		}
		slog.Error("attach telegram file", "error", err)
		s.reply(ctx, state.ChatID, OutgoingMessage{Text: "Не удалось прикрепить файл. Попробуйте ещё раз."})
		return
	}
	msg := OutgoingMessage{
		HTML: true,
		Buttons: [][]InlineButton{
			{{Text: "Отменить прикрепление", CallbackData: fmt.Sprintf("undo:att:%d", att.ID)}},
		},
	}
	if target == "exp" {
		msg.Text = "✅ <b>Чек прикреплён к расходу</b>\n" +
			quoteBlock(domain.CategoryLabelRU(exp.Category)+" · <b>"+s.formatAmount(exp.Amount)+"</b>")
		s.addExpenseLink(&msg, exp.ID)
	} else {
		msg.Text = "✅ <b>Файл прикреплён к работе</b>\n" +
			quoteBlock("<b>"+escapeHTML(logItem.Title)+"</b> · "+dateLabel(logItem.DoneDate))
	}
	if len(s.cars) > 1 {
		msg.Text += "\n<i>" + escapeHTML(s.active.Name) + "</i>"
	}
	s.publish(ctx, state.ChatID, promptID, msg)
}

func (s *chatSession) cancelPending(ctx context.Context, chatID int64, messageID, promptID int) {
	state := s.state
	if state.Mode == domain.ChatModeIdle {
		s.reply(ctx, chatID, OutgoingMessage{HTML: true, Text: "📄 <b>Черновик</b>\n<i>Открытых черновиков нет. Чтобы отменить сохранённую запись, нажмите /undo.</i>"})
		return
	}
	var draft ParsedExpense
	_ = json.Unmarshal([]byte(state.DraftJSON), &draft)
	if promptID == 0 {
		promptID = draft.PromptMessageID
	}
	idle := state.WithoutDraft()
	if err := s.intake.SaveTelegramDraft(ctx, idle, messageID); err != nil {
		if !errors.Is(err, store.ErrTelegramMessageProcessed) {
			slog.Error("cancel telegram draft", "error", err)
			s.reply(ctx, chatID, OutgoingMessage{Text: "Не удалось закрыть черновик. Попробуйте ещё раз."})
		}
		return
	}
	if state.PendingFilePath != nil && *state.PendingFilePath != "" {
		s.removeFile(*state.PendingFilePath)
	}
	if draft.AnalyticsID != "" {
		s.trackRetention(ctx, store.RetentionExpenseCancelled, draft.AnalyticsID, "")
	}
	s.publish(ctx, chatID, promptID, OutgoingMessage{HTML: true, Text: "✅ <b>Черновик закрыт</b>\n<i>Ничего не записал.</i>"})
}

func categoryButtons(prefix string) [][]InlineButton {
	return [][]InlineButton{
		{
			{Text: "Топливо", CallbackData: prefix + "fuel"},
			{Text: "Сервис", CallbackData: prefix + "service"},
			{Text: "Мойка", CallbackData: prefix + "wash"},
		},
		{
			{Text: "Парковка", CallbackData: prefix + "parking"},
			{Text: "Страховка", CallbackData: prefix + "insurance"},
			{Text: "Шины", CallbackData: prefix + "tires"},
		},
		{
			{Text: "Другое", CallbackData: prefix + "other"},
		},
	}
}
