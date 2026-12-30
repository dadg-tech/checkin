package botchat

import (
	"context"
	"errors"
	"fmt"
	"log/slog"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func (s *chatSession) undoLast(ctx context.Context, chatID int64) {
	state := s.state
	msg := OutgoingMessage{HTML: true}
	var button InlineButton
	switch {
	case state.LastIntakeBatchID != nil:
		msg.Text = "📄 <b>Отменить последнюю запись?</b>\n" +
			quoteBlock("Удалю данные и файлы из этого сообщения. Если менялись сроки ТО или пробег, пересчитаю их.")
		button = InlineButton{Text: "Отменить запись", Style: "danger", CallbackData: fmt.Sprintf("undo:intake:%d", *state.LastIntakeBatchID)}
	case state.LastAttachmentID != nil:
		att, err := s.telegram.Attachment(ctx, *state.LastAttachmentID)
		if err != nil {
			s.reply(ctx, chatID, OutgoingMessage{Text: "Вложение недоступно."})
			return
		}
		msg.Text = "📄 <b>Удалить прикреплённый файл?</b>\n" + quoteBlock(escapeHTML(att.OriginalName))
		button = InlineButton{Text: "Удалить файл", Style: "danger", CallbackData: fmt.Sprintf("undo:att:%d", att.ID)}
	case state.LastExpenseID != nil:
		exp, err := s.finance.ExpenseByID(ctx, *state.LastExpenseID)
		if err != nil {
			s.reply(ctx, chatID, OutgoingMessage{Text: "Расход недоступен."})
			return
		}
		msg.Text = "📄 <b>Отменить расход?</b>\n" +
			quoteBlock(domain.CategoryLabelRU(exp.Category)+" · <b>"+s.formatAmount(exp.Amount)+"</b> · "+expenseDateLabel(exp))
		button = InlineButton{Text: "Удалить расход", Style: "danger", CallbackData: fmt.Sprintf("undo:exp:%d", exp.ID)}
	default:
		s.reply(ctx, chatID, OutgoingMessage{HTML: true, Text: "<i>Нет последней записи для отмены.</i>"})
		return
	}
	msg.Buttons = [][]InlineButton{{{Text: "Оставить", CallbackData: "undo:keep"}, button}}
	s.reply(ctx, chatID, msg)
}

func undoConflictMessage(err error) string {
	switch {
	case errors.Is(err, store.ErrRecordForbidden):
		return "Отмена затронет записи другого участника гаража. Попросите владельца проверить связи в приложении."
	case errors.Is(err, store.ErrWorkOrderConflict):
		return "Визит уже подтверждён в приложении. Чтобы изменить записи, откройте журнал расходов."
	case errors.Is(err, store.ErrTelegramProjectLinked):
		return "Расход связан с проектом дооснащения. Чтобы отменить запись, сначала отвяжите расход в проекте."
	}
	return ""
}

func (s *chatSession) undoIntakeByID(ctx context.Context, chatID, batchID int64, promptID int) {
	result, err := s.intake.UndoTelegramIntake(ctx, chatID, batchID)
	if !s.finishRecordUndo(ctx, chatID, promptID, result.DeletedFiles, err, "undo telegram intake", "Запись уже была отменена.") {
		return
	}
	if s.state.LastIntakeBatchID != nil && *s.state.LastIntakeBatchID == batchID {
		s.state.LastIntakeBatchID = nil
		s.state.LastExpenseID = nil
		s.state.LastAttachmentID = nil
	}
	text := "✅ <b>Запись отменена</b>"
	if len(result.RestoredMaintenance) > 0 {
		text += "\n<i>Восстановил прежние сроки ТО.</i>"
	}
	s.publish(ctx, chatID, promptID, OutgoingMessage{Text: text, HTML: true})
}

func (s *chatSession) undoExpenseByID(ctx context.Context, chatID, expenseID int64, promptID int) {
	paths, err := s.finance.DeleteTelegramExpense(ctx, chatID, expenseID)
	if !s.finishRecordUndo(ctx, chatID, promptID, paths, err, "undo expense from telegram", "Запись уже была удалена.") {
		return
	}
	s.publish(ctx, chatID, promptID, OutgoingMessage{HTML: true, Text: "✅ <b>Запись отменена</b>"})
}

func (s *chatSession) finishRecordUndo(ctx context.Context, chatID int64, promptID int, paths []string, err error, logMessage, missingMessage string) bool {
	if message := undoConflictMessage(err); message != "" {
		s.publish(ctx, chatID, promptID, OutgoingMessage{HTML: true, Text: "<i>" + escapeHTML(message) + "</i>"})
		return false
	}
	if errors.Is(err, store.ErrNotFound) {
		s.reply(ctx, chatID, OutgoingMessage{HTML: true, Text: "<i>" + escapeHTML(missingMessage) + "</i>"})
		return false
	}
	if err != nil {
		slog.Error(logMessage, "error", err)
		s.reply(ctx, chatID, OutgoingMessage{HTML: true, Text: "<i>Не удалось отменить запись. Попробуйте ещё раз через /undo или удалите её в гараже.</i>"})
		return false
	}
	for _, p := range paths {
		s.removeFile(p)
	}
	return true
}

func (s *chatSession) undoAttachmentByID(ctx context.Context, chatID, attID int64, promptID int) {
	filePath, err := s.telegram.DeleteTelegramAttachment(ctx, chatID, attID)
	if errors.Is(err, store.ErrNotFound) {
		s.reply(ctx, chatID, OutgoingMessage{HTML: true, Text: "<i>Вложение уже удалено.</i>"})
		return
	}
	if err != nil {
		slog.Error("undo attachment from telegram", "error", err)
		s.reply(ctx, chatID, OutgoingMessage{HTML: true, Text: "<i>Не удалось удалить файл. Попробуйте ещё раз или удалите его в гараже.</i>"})
		return
	}
	s.removeFile(filePath)
	s.publish(ctx, chatID, promptID, OutgoingMessage{HTML: true, Text: "✅ <b>Вложение удалено</b>"})
}
