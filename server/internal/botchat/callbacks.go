package botchat

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"log/slog"
	"strconv"
	"strings"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/go-telegram/bot/models"
)

func (s *chatSession) handleCallback(ctx context.Context, cb *models.CallbackQuery) {
	chatID := s.state.ChatID
	messageID := cb.Message.Message.ID
	if strings.HasPrefix(cb.Data, "notif:") {
		s.handleNotificationCallback(ctx, cb)
		return
	}
	if strings.HasPrefix(cb.Data, "pk_") {
		s.handleParkingCallback(ctx, cb)
		return
	}

	if cb.Data == "car:list" {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		s.sendCarPicker(ctx)
		return
	}
	if value, ok := strings.CutPrefix(cb.Data, "car:pick:"); ok {
		s.selectCar(ctx, cb, value)
		return
	}

	carKey, data, ok := strings.Cut(cb.Data, ":")
	if s.readOnly && !strings.HasPrefix(data, "pay:") && !strings.HasPrefix(data, "view:") && !strings.HasPrefix(data, "warranty:") && !strings.HasPrefix(data, "warranty_ok:") && !strings.HasPrefix(data, "receipt:") &&
		!strings.HasPrefix(data, "ied_save:") && !strings.HasPrefix(data, "ied_hide:") && !strings.HasPrefix(data, "rec:") {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, truncateRunes(s.readOnlyNotice(), 200))
		return
	}
	if ok && (strings.HasPrefix(data, "pay:") || strings.HasPrefix(data, "fuelgap:") || strings.HasPrefix(data, "task:") || strings.HasPrefix(data, "warranty:") || strings.HasPrefix(data, "warranty_ok:") || strings.HasPrefix(data, "warranty_sym:") || strings.HasPrefix(data, "receipt:") || strings.HasPrefix(data, "insurance:") || strings.HasPrefix(data, "ied_save:") || strings.HasPrefix(data, "ied_hide:") || strings.HasPrefix(data, "rec:") || data == "week") {
		// A reminder may concern any of the sender's active cars. Route this tap
		// without switching the chat or resetting a draft on the selected car.
		for _, car := range s.cars {
			if carKey == callbackCarKey(car.ID) {
				if strings.HasPrefix(data, "fuelgap:") {
					if routed, allowed := s.fuelReminderCar(car); allowed {
						routed.handleFuelReminder(ctx, cb, data)
					} else {
						_ = s.messenger.AnswerCallback(ctx, cb.ID, "Машина недоступна.")
					}
					return
				}
				if data == "week" {
					if car.AccessRole != domain.RoleOwner {
						_ = s.messenger.AnswerCallback(ctx, cb.ID, "Перенести напоминание может только владелец.")
						return
					}
					routed := *s
					routed.useCar(car)
					routed.snoozeWeek(ctx, cb)
					return
				}
				if strings.HasPrefix(data, "insurance:") {
					if car.AccessRole != domain.RoleOwner {
						_ = s.messenger.AnswerCallback(ctx, cb.ID, "Продлить полис может только владелец.")
						return
					}
					routed := *s
					routed.useCar(car)
					routed.renewInsurance(ctx, cb, data)
					return
				}
				if strings.HasPrefix(data, "ied_save:") || strings.HasPrefix(data, "ied_hide:") {
					if car.AccessRole != domain.RoleOwner {
						_ = s.messenger.AnswerCallback(ctx, cb.ID, "Чек может обработать только владелец.")
						return
					}
					routed := *s
					routed.useCar(car)
					if !routed.carWritable(ctx) {
						_ = s.messenger.AnswerCallback(ctx, cb.ID, truncateRunes(routed.readOnlyNotice(), 200))
						return
					}
					routed.handleInboundDraftCallback(ctx, cb, data)
					return
				}
				routed := *s
				routed.useCar(car)
				if strings.HasPrefix(data, "pay:") {
					routed.handleRecurringTemplate(ctx, cb, data)
					return
				}
				if strings.HasPrefix(data, "rec:") {
					if !strings.HasPrefix(data, "rec:view:") {
						if car.AccessRole != domain.RoleOwner {
							_ = s.messenger.AnswerCallback(ctx, cb.ID, "Рекомендации может менять только владелец.")
							return
						}
						if car.ID != s.active.ID && !routed.carWritable(ctx) {
							_ = s.messenger.AnswerCallback(ctx, cb.ID, truncateRunes(routed.readOnlyNotice(), 200))
							return
						}
					}
					routed.handleRecommendationCallback(ctx, cb, data)
					return
				}
				if strings.HasPrefix(data, "task:") {
					if car.ID != s.active.ID && !routed.carWritable(ctx) {
						_ = s.messenger.AnswerCallback(ctx, cb.ID, truncateRunes(routed.readOnlyNotice(), 200))
						return
					}
					routed.handleTaskCallback(ctx, cb, data)
				} else {
					_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
					routed.warrantyCallback(ctx, data)
				}
				return
			}
		}
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Машина недоступна.")
		return
	}
	if !ok || s.parking == nil || carKey != callbackCarKey(s.active.ID) {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Кнопка недоступна. Проверьте выбранную машину в /cars.")
		return
	}
	unscoped := *cb
	unscoped.Data = data
	cb = &unscoped
	if s.handleForwardCallback(ctx, cb, data) {
		return
	}

	switch {
	case strings.HasPrefix(data, "voice:"):
		s.confirmVoiceTransfer(ctx, cb)
	case strings.HasPrefix(data, "view:"):
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		s.showQuery(ctx, garageQuery(data), messageID)
	case strings.HasPrefix(data, string(odometerAI)+":"):
		s.refineOdometer(ctx, cb, strings.TrimPrefix(data, string(odometerAI)+":"))
	case strings.HasPrefix(data, string(odometerConfirm)+":"):
		s.confirmAIOdometer(ctx, cb, strings.TrimPrefix(data, string(odometerConfirm)+":"))
	case strings.HasPrefix(data, string(receiptAI)+":"):
		s.refineReceipt(ctx, cb, strings.TrimPrefix(data, string(receiptAI)+":"))
	case strings.HasPrefix(data, "est_ai:"):
		s.auditEstimate(ctx, cb, strings.TrimPrefix(data, "est_ai:"))
	case data == "estimate:check", s.awaitingEstimate():
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		s.promptEstimate(ctx)
	case data == "sto:visit":
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		s.sendStoVisitLink(ctx)
	case s.state.Mode == domain.ChatModeSymptom:
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		s.promptSymptom(ctx)
	case data == "entry:resume" && s.state.Mode == domain.ChatModeIdle:
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Черновик уже закрыт.")
	case data == "entry:resume", data == "entry:add":
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		s.beginExpense(ctx, 0)
	case strings.HasPrefix(data, "entry:"):
		s.handleEntryCallback(ctx, cb)
	case data == "tpl:close":
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		s.publish(ctx, chatID, messageID, OutgoingMessage{Text: "Список шаблонов закрыт."})

	case data == "tpl:list":
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Шаблоны")
		s.sendTemplatePicker(ctx, chatID)
		return

	case strings.HasPrefix(data, "tpl:pick:"):
		id, err := strconv.ParseInt(strings.TrimPrefix(data, "tpl:pick:"), 10, 64)
		if err != nil || id <= 0 {
			_ = s.messenger.AnswerCallback(ctx, cb.ID, "Некорректный шаблон")
			return
		}
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Открываем шаблон")
		s.pickTemplate(ctx, chatID, id)
		return

	case strings.HasPrefix(data, "tpl:"):
		s.handlePreviewCallback(ctx, chatID, cb)
		return
	case data == "undo:keep":
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		s.publish(ctx, chatID, messageID, OutgoingMessage{HTML: true, Text: "<i>Оставил всё как было.</i>"})
	case strings.HasPrefix(data, "undo:intake:"):
		id, err := strconv.ParseInt(strings.TrimPrefix(data, "undo:intake:"), 10, 64)
		if err != nil || id <= 0 {
			_ = s.messenger.AnswerCallback(ctx, cb.ID, "Некорректная запись")
			return
		}
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Отменяем запись")
		s.undoIntakeByID(ctx, chatID, id, messageID)
		return

	case strings.HasPrefix(data, "undo:exp:"):
		id, err := strconv.ParseInt(strings.TrimPrefix(data, "undo:exp:"), 10, 64)
		if err != nil || id <= 0 {
			_ = s.messenger.AnswerCallback(ctx, cb.ID, "Некорректная запись")
			return
		}
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Отменяем запись")
		s.undoExpenseByID(ctx, chatID, id, messageID)
		return

	case strings.HasPrefix(data, "undo:att:"):
		id, err := strconv.ParseInt(strings.TrimPrefix(data, "undo:att:"), 10, 64)
		if err != nil || id <= 0 {
			_ = s.messenger.AnswerCallback(ctx, cb.ID, "Некорректное вложение")
			return
		}
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Удаляем вложение")
		s.undoAttachmentByID(ctx, chatID, id, messageID)
	default:
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Кнопка устарела. Откройте /add.")
	}
}

func (s *chatSession) handleEntryCallback(ctx context.Context, cb *models.CallbackQuery) {
	chatID := s.state.ChatID
	token, action, ok := strings.Cut(strings.TrimPrefix(cb.Data, "entry:"), ":")
	state := s.state
	var draft ParsedExpense
	if !ok || token == "" ||
		(state.Mode != domain.ChatModeClarifyExpense && state.Mode != domain.ChatModePendingPhoto) ||
		json.Unmarshal([]byte(state.DraftJSON), &draft) != nil || draft.PreviewID != token {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Черновик закрыт. Откройте /add.")
		return
	}
	draft.PromptMessageID = cb.Message.Message.ID
	switch {
	case action == "cancel":
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		s.cancelPending(ctx, chatID, 0, draft.PromptMessageID)
	case strings.HasPrefix(action, "cat:"):
		if !s.allowRubleCallback(ctx, cb.ID) {
			return
		}
		category := domain.Category(strings.TrimPrefix(action, "cat:"))
		if !category.Valid() {
			_ = s.messenger.AnswerCallback(ctx, cb.ID, "Неизвестная категория")
			return
		}
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		draft.Category = category
		s.processDraft(ctx, state, draft, 0)
	case state.Mode == domain.ChatModePendingPhoto && (strings.HasPrefix(action, "exp:") || strings.HasPrefix(action, "log:")):
		s.handleAttachmentCallback(ctx, cb, state, action)
	default:
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Кнопка устарела")
	}
}

func (s *chatSession) handleAttachmentCallback(ctx context.Context, cb *models.CallbackQuery, state domain.TelegramChatState, action string) {
	target, value, _ := strings.Cut(action, ":")
	id, err := strconv.ParseInt(value, 10, 64)
	if err != nil || id <= 0 || state.PendingFilePath == nil || (target != "exp" && target != "log") {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Запись недоступна")
		return
	}
	_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
	s.attachPendingFile(ctx, state, target, id, cb.Message.Message.ID)
}

func (s *chatSession) handlePreviewCallback(ctx context.Context, chatID int64, cb *models.CallbackQuery) {
	if !s.allowRubleCallback(ctx, cb.ID) {
		return
	}
	previewID, action, valid := strings.Cut(strings.TrimPrefix(cb.Data, "tpl:"), ":")
	state := s.state
	var draft ParsedExpense
	if !valid || previewID == "" || state.Mode != domain.ChatModeConfirmTemplate ||
		json.Unmarshal([]byte(state.DraftJSON), &draft) != nil || draft.PreviewID != previewID {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Предпросмотр устарел. Откройте последний черновик.")
		return
	}
	draft.PromptMessageID = cb.Message.Message.ID
	switch {
	case action == "split" && len(draft.ReceiptItems) > 0 && state.PendingFilePath != nil:
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Сохраняем покупки")
		file := pendingAttachment(state)
		s.saveIntake(ctx, chatID, 0, domain.IntakeData{
			Amount: draft.Amount, Date: draft.Date, Source: draft.Source,
			OdometerKm: draft.OdometerKm, ReceiptItems: draft.ReceiptItems,
		}, &file)
	case draft.DuplicateID != 0 && strings.HasPrefix(action, "exp:"):
		id, multiple, err := s.matchingExpense(ctx, draft.Date, draft.Amount)
		if err != nil || multiple || id != draft.DuplicateID || action != "exp:"+strconv.FormatInt(id, 10) {
			_ = s.messenger.AnswerCallback(ctx, cb.ID, "Записи изменились. Проверьте чек.")
			s.publishExpensePreview(ctx, state, draft, "", 0)
			return
		}
		s.handleAttachmentCallback(ctx, cb, state, action)
	case len(draft.ReceiptItems) > 0 && action != "cancel" && action != "preview":
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Выберите действие с чеком.")
	case action == "tank" && (draft.BankNotice || draft.Source == domain.QR) && draft.Category == domain.Fuel:
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		draft.FullTank = !draft.FullTank
		s.publishExpensePreview(ctx, state, draft, "", 0)
	case action == "save" && draft.DuplicateID == 0, action == "duplicate" && draft.DuplicateID != 0:
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Сохраняем")
		s.saveDraft(ctx, state, draft, 0)
	case action == "cancel":
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Отменено")
		s.cancelPending(ctx, chatID, 0, draft.PromptMessageID)
	case action == "categories":
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Выберите категорию")
		draft.PreviewID = rand.Text()[:16]
		if !s.savePreview(ctx, &state, &draft, 0) {
			return
		}
		prefix := "tpl:" + draft.PreviewID + ":"
		buttons := categoryButtons(prefix + "cat:")
		buttons = append(buttons, []InlineButton{{Text: "К черновику", CallbackData: prefix + "preview"}})
		s.publishPreview(ctx, state, draft, OutgoingMessage{
			HTML: true, Text: "<b>Изменить расход</b>\nВыберите категорию или напишите новую сумму.", Buttons: buttons,
		})
	case action == "preview":
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		s.publishExpensePreview(ctx, state, draft, "", 0)
	case strings.HasPrefix(action, "cat:"):
		category := domain.Category(strings.TrimPrefix(action, "cat:"))
		if !category.Valid() {
			_ = s.messenger.AnswerCallback(ctx, cb.ID, "Неизвестная категория")
			return
		}
		_ = s.messenger.AnswerCallback(ctx, cb.ID, domain.CategoryLabelRU(category))
		draft.Category = category
		s.publishExpensePreview(ctx, state, draft, "", 0)
	case draft.TemplateID == nil && (strings.HasPrefix(action, "exp:") || strings.HasPrefix(action, "log:")):
		s.handleAttachmentCallback(ctx, cb, state, action)
	}
}

func (s *chatSession) confirmPreview(ctx context.Context, messageID int) {
	state := s.state
	var draft ParsedExpense
	_ = json.Unmarshal([]byte(state.DraftJSON), &draft)

	if draft.DuplicateID != 0 || len(draft.ReceiptItems) > 0 {
		s.publishExpensePreview(ctx, state, draft, "", messageID)
		return
	}
	if draft.Amount > 0 && draft.Category.Valid() {
		s.saveDraft(ctx, state, draft, messageID)
		return
	}
	notice := "Сначала укажите сумму расхода в рублях."
	if draft.Amount > 0 {
		notice = "Сначала выберите категорию."
	}
	s.publishExpensePreview(ctx, state, draft, notice, messageID)
}

func (s *chatSession) publishExpensePreview(ctx context.Context, state domain.TelegramChatState, draft ParsedExpense, notice string, messageID int) bool {
	return s.publishExpensePreviewWithReceiptAI(ctx, state, draft, notice, messageID, "", false)
}

func (s *chatSession) publishExpensePreviewWithReceiptAI(ctx context.Context, state domain.TelegramChatState, draft ParsedExpense, notice string, messageID int, receiptOCR string, useVision bool) bool {
	if !s.allowRubleInput(ctx) {
		return false
	}
	if draft.BankNotice && draft.Category != domain.Fuel {
		draft.FullTank = false
		draft.LitersML = nil
	}
	if draft.BankNotice || state.PendingFilePath != nil {
		id, multiple, err := s.matchingExpense(ctx, draft.Date, draft.Amount)
		if err != nil {
			return false
		}
		draft.DuplicateID, draft.MultipleMatches = id, multiple
	}
	if draft.TemplateKey == "" {
		draft.TemplateKey = "telegram-template:" + rand.Text()
	}
	draft.PreviewID = rand.Text()[:16]
	state.Mode = domain.ChatModeConfirmTemplate
	if !s.savePreview(ctx, &state, &draft, messageID) {
		return false
	}
	msg := s.expensePreview(ctx, state, draft, notice)
	if receiptOCR != "" || useVision {
		if row := s.ocrAIButton(refineWithAI, pendingOCRAI{action: receiptAI, text: receiptOCR, useVision: useVision, previewID: draft.PreviewID}); row != nil {
			if useVision {
				msg.Text += "\nНажатием кнопки вы отправите фото чека без EXIF провайдеру ИИ."
			} else {
				msg.Text += "\nНажатием кнопки вы отправите распознанный текст чека провайдеру ИИ."
			}
			msg.Buttons = append(msg.Buttons, row)
		}
	}
	s.publishPreview(ctx, state, draft, msg)
	return true
}

func (s *chatSession) savePreview(ctx context.Context, state *domain.TelegramChatState, draft *ParsedExpense, messageID int) bool {
	if !s.allowRubleInput(ctx) {
		return false
	}
	draft.AnalyticsID = expenseFlow(*draft, messageID)
	raw, _ := json.Marshal(draft)
	state.DraftJSON = string(raw)
	if err := s.intake.SaveTelegramDraft(ctx, *state, messageID); err != nil {
		if !errors.Is(err, store.ErrTelegramMessageProcessed) {
			slog.Error("save telegram preview", "error", err)
			s.reply(ctx, state.ChatID, OutgoingMessage{Text: "Не удалось обновить черновик. Попробуйте ещё раз."})
		}
		return false
	}
	s.trackRetention(ctx, store.RetentionExpenseStarted, draft.AnalyticsID, "")
	return true
}

func (s *chatSession) publishPreview(ctx context.Context, state domain.TelegramChatState, draft ParsedExpense, msg OutgoingMessage) {
	messageID := s.publish(ctx, state.ChatID, draft.PromptMessageID, msg)
	if messageID <= 0 {
		return
	}
	s.trackRetention(ctx, store.RetentionExpenseDraftShown, draft.AnalyticsID, "")
	if messageID != draft.PromptMessageID {
		draft.PromptMessageID = messageID
		raw, _ := json.Marshal(draft)
		state.DraftJSON = string(raw)
		if err := s.intake.SaveTelegramDraft(ctx, state, 0); err != nil {
			slog.Error("save telegram card ID", "error", err)
		}
	}
}
