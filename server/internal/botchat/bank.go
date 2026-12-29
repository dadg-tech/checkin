package botchat

import (
	"context"
	"encoding/json"
	"log/slog"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"checkin/server/internal/banknotice"
	"checkin/server/internal/domain"
	"github.com/go-telegram/bot/models"
)

var (
	statementFileName = regexp.MustCompile(`(?i)выписк|statement|история.?операц|операции|vypisk|реестр.?операц`)
	receiptFileName   = regexp.MustCompile(`(?i)(?:^|[^\p{L}])(?:чек|квитанц\p{L}*|receipt)(?:$|[^\p{L}])`)
)

func isStatementFileName(name string) bool {
	return !receiptFileName.MatchString(name) && statementFileName.MatchString(name)
}

func pdfDocument(doc *models.Document) bool {
	return doc != nil && (strings.EqualFold(filepath.Ext(doc.FileName), ".pdf") || doc.MimeType == "application/pdf")
}

func statementDocument(doc *models.Document) bool {
	switch strings.ToLower(filepath.Ext(doc.FileName)) {
	case ".csv", ".xlsx", ".xls", ".ods":
		return true
	}
	if pdfDocument(doc) && isStatementFileName(doc.FileName) {
		return true
	}
	switch doc.MimeType {
	case "text/csv", "application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
		return true
	}
	return false
}

func (s *chatSession) bankReply(ctx context.Context, id int, msg OutgoingMessage) {
	if err := s.store.SkipTelegramMessage(ctx, s.state.ChatID, id); err != nil {
		slog.Warn("record skipped telegram message", "error", err)
	}
	s.reply(ctx, s.state.ChatID, msg)
}

func (s *chatSession) sendStatementImport(ctx context.Context, messageID int) {
	if !s.allowRubleInput(ctx) {
		return
	}
	if !s.requireCar(ctx, messageID) {
		return
	}
	text := "Чтобы разобрать выписку, откройте «Расходы» → «Выписка из банка» и выберите файл на устройстве. В чат достаточно прислать сообщение об одной покупке без кодов и реквизитов."
	var buttons [][]InlineButton
	if link := s.appLink("expenses", ""); link != "" {
		text = "Кнопка «Загрузить выписку» откроет импорт для этой машины. Файл выберите на устройстве. В чат достаточно прислать одно уведомление о покупке, без кодов и реквизитов."
		buttons = [][]InlineButton{{appButton("Загрузить выписку", link+"&bank=1", "primary")}}
	}
	s.bankReply(ctx, messageID, OutgoingMessage{
		HTML: true, Buttons: buttons,
		Text: "📊 <b>Выписка из банка</b>\n" + quoteBlock(text),
	})
}

// Inspect both text and captions before the diary, quick entry, downloads or AI.
func (s *chatSession) handleBankMessage(ctx context.Context, msg *models.Message) bool {
	if msg.Document != nil && statementDocument(msg.Document) {
		s.sendStatementImport(ctx, msg.ID)
		return true
	}
	// For PDFs inspect the document before acting on its caption.
	if s.handleBankTextAt(ctx, msg.Text, msg.ID, s.bankMessageDate(msg)) || (!pdfDocument(msg.Document) && s.handleBankTextAt(ctx, msg.Caption, msg.ID, s.bankMessageDate(msg))) {
		return true
	}
	if msg.Text == "" && s.state.Mode == domain.ChatModeConfirmTemplate {
		var draft ParsedExpense
		if json.Unmarshal([]byte(s.state.DraftJSON), &draft) == nil && (draft.BankNotice || len(draft.ReceiptItems) > 0) {
			s.bankReply(ctx, msg.ID, OutgoingMessage{HTML: true, Text: "📊 <b>Покупка из банка</b>\n<i>Сначала сохраните покупку или закройте её через /cancel. Затем можно прислать чек.</i>"})
			return true
		}
	}
	return false
}

func (s *chatSession) bankMessageDate(msg *models.Message) time.Time {
	now := s.clock()
	if origin := msg.ForwardOrigin; origin != nil {
		var date int
		switch origin.Type {
		case models.MessageOriginTypeUser:
			date = origin.MessageOriginUser.Date
		case models.MessageOriginTypeHiddenUser:
			date = origin.MessageOriginHiddenUser.Date
		case models.MessageOriginTypeChat:
			date = origin.MessageOriginChat.Date
		case models.MessageOriginTypeChannel:
			date = origin.MessageOriginChannel.Date
		}
		if date > 0 {
			return time.Unix(int64(date), 0).In(now.Location())
		}
	}
	return now
}

func (s *chatSession) handleBankText(ctx context.Context, text string, id int) bool {
	return s.handleBankTextAt(ctx, text, id, s.clock())
}

func (s *chatSession) handleBankTextAt(ctx context.Context, text string, id int, date time.Time) bool {
	if strings.TrimSpace(text) == "" {
		return false
	}
	if _, ok := parsePastedReceiptQR(text); ok {
		return false
	}
	notice := banknotice.Parse(text, date)
	if notice.Kind != banknotice.Ordinary && s.parking != nil && !s.allowRubleInput(ctx) {
		return true
	}
	switch notice.Kind {
	case banknotice.Ordinary:
		return false
	case banknotice.Statement:
		s.sendStatementImport(ctx, id)
		return true
	case banknotice.Skip:
		s.bankReply(ctx, id, OutgoingMessage{
			HTML: true,
			Text: "📊 <b>Покупка из банка</b>\n" +
				quoteBlock("Ничего не записал. Подходит только завершённая покупка. Не присылайте коды или реквизиты карты."),
		})
		return true
	case banknotice.Clarify:
		s.bankReply(ctx, id, OutgoingMessage{
			HTML: true,
			Text: "📊 <b>Покупка из банка</b>\n" +
				quoteBlock("Не удалось определить одну покупку с суммой в рублях и продавцом. Пришлите их без реквизитов, например <code>Покупка 950 ₽ Автомойка</code>."),
		})
		return true
	}

	if !s.requireCar(ctx, id) {
		return true
	}
	if s.state.Mode != domain.ChatModeIdle || s.state.PendingFilePath != nil {
		s.bankReply(ctx, id, OutgoingMessage{HTML: true, Text: "📊 <b>Покупка из банка</b>\n<i>Уже открыт черновик. Завершите его или закройте через /cancel, затем пришлите уведомление ещё раз.</i>"})
		return true
	}
	if len(s.allCars) > 1 {
		text = strings.TrimSpace(text)
		if command, args := splitCommand(text); command == "/"+commandAdd {
			text = args
		}
		if car, _, matched := matchCarPrefix(s.allCars, text); matched && car.ID != s.active.ID {
			s.bankReply(ctx, id, OutgoingMessage{HTML: true, Text: "📊 <b>Покупка из банка</b>\n<i>Выберите машину через /cars и пришлите уведомление ещё раз.</i>"})
			return true
		}
	}
	if notice.Category == "" {
		notice.Category = ParseQuickExpense(notice.Merchant, notice.Date).Category
	}
	if rules, err := s.intake.BankRules(ctx); err == nil {
		key := domain.BankMerchantKey(notice.Merchant)
		for name, category := range rules {
			if domain.BankMerchantKey(name) == key && category.Valid() {
				notice.Category = category
				break
			}
		}
	}
	s.publishExpensePreview(ctx, s.state, ParsedExpense{
		BankNotice: true, Amount: notice.Amount, Date: notice.Date, Comment: notice.Merchant, Category: notice.Category,
	}, "", id)
	return true
}

// Compare with all purchases for this car, including statement imports and
// manually recorded expenses. A matching total is only a warning.
func (s *chatSession) matchingExpense(ctx context.Context, date string, amount domain.Kopecks) (id int64, multiple bool, err error) {
	if amount <= 0 {
		return 0, false, nil
	}
	if date == "" {
		date = s.clock().Format(time.DateOnly)
	}
	expenses, err := s.finance.ExpensesForExport(ctx, "", date, date, nil)
	if err != nil {
		s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: "Не удалось проверить повторные расходы. Попробуйте ещё раз."})
		return 0, false, err
	}
	for _, expense := range expenses {
		if expense.Amount == amount {
			if id != 0 {
				return id, true, nil
			}
			id = expense.ID
		}
	}
	return id, false, nil
}

func (s *chatSession) saveDocument(ctx context.Context, state domain.TelegramChatState, messageID int, data domain.IntakeData) bool {
	if intakeHasMoney(data) && !s.allowRubleInput(ctx) {
		return false
	}
	save := func() bool {
		file := pendingAttachment(state)
		return s.saveIntake(ctx, state.ChatID, messageID, data, &file)
	}
	if s.state.Mode == domain.ChatModeConfirmTemplate || data.IsWorkOrder || len(data.Works) > 0 || len(data.Parts) > 0 {
		return save()
	}
	expenses, err := data.Expenses()
	if err != nil || len(expenses) == 0 {
		return save()
	}
	// For a mixed receipt the bank debit is the printed total, before
	// excluding personal purchases and splitting the rest by category.
	id, _, err := s.matchingExpense(ctx, data.Date, data.Amount)
	if err != nil {
		return false
	}
	if id == 0 {
		return save()
	}
	draft := ParsedExpense{Amount: data.Amount, Date: data.Date, Source: data.Source, OdometerKm: data.OdometerKm}
	if len(data.ReceiptItems) > 1 {
		draft.ReceiptItems = data.ReceiptItems
		for i, item := range draft.ReceiptItems {
			if item.Personal {
				draft.ReceiptItems[i].Name = ""
			}
		}
	} else {
		exp := expenses[0]
		draft.Category, draft.Comment, draft.LitersML = exp.Category, exp.Comment, exp.LitersML
	}
	saved := s.publishExpensePreview(ctx, state, draft, "", messageID)
	if saved && s.state.PendingFilePath != nil {
		s.removeFile(*s.state.PendingFilePath)
	}
	return saved
}
