package botchat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"checkin/server/internal/banknotice"
	"checkin/server/internal/domain"
	"checkin/server/internal/intake"
	"checkin/server/internal/store"
	"github.com/go-telegram/bot/models"
)

type ForwardIntent string

const (
	ForwardIntentExpense   ForwardIntent = "expense"
	ForwardIntentEstimate  ForwardIntent = "estimate"
	ForwardIntentPartsCart ForwardIntent = "parts_cart"
	ForwardIntentSymptom   ForwardIntent = "symptom"
)

type forwardRouteDraft struct {
	ForwardRouter   bool          `json:"forwardRouter"`
	Intent          ForwardIntent `json:"intent"`
	Text            string        `json:"text,omitempty"`
	Caption         string        `json:"caption,omitempty"`
	ForwardDate     string        `json:"forwardDate"`
	HasPhoto        bool          `json:"hasPhoto,omitempty"`
	PhotoFileID     string        `json:"photoFileId,omitempty"`
	DocFileID       string        `json:"docFileId,omitempty"`
	DocFileName     string        `json:"docFileName,omitempty"`
	DocMimeType     string        `json:"docMimeType,omitempty"`
	MessageID       int           `json:"messageId"`
	PromptMessageID int           `json:"promptMessageId"`
	Summary         string        `json:"summary"`
}

var (
	forwardEstimateFile = regexp.MustCompile(`(?i)(?:^|[^\p{L}])(?:заказ[\s-]+наряд\p{L}*|наряд\p{L}*|сч[её]т\p{L}*|калькуляц\p{L}*|сто|сервис\p{L}*|работ\p{L}*)(?:$|[^\p{L}])`)
	forwardServiceWork  = regexp.MustCompile(`(?i)(?:^|[^\p{L}])(?:замен|диагностик|ремонт|провер|регулиров|установ|снят|сборк|разбор|промыв|прокач|балансир|сход|развал|шиномонтаж|работ)\p{L}*`)
	forwardOBD          = regexp.MustCompile(`(?i)(?:^|[^\p{L}\p{N}])([PBCU][0-9]{4})(?:$|[^\p{L}\p{N}])`)
	forwardSymptom      = regexp.MustCompile(`(?i)(?:^|[^\p{L}])(?:check\s+engine|чек\s+энжин|стук|стучит|скрип|вибрац|троит|глохнет|течь|подтека|дым|ошибк|пинается|д[её]ргается|гул|гудит|свист|перегрев|не заводится|горит лампа|чек горит)\p{L}*`)
)

func classifyForwardedMessage(msg *models.Message, clockNow time.Time) (ForwardIntent, string, bool) {
	if msg == nil || msg.ForwardOrigin == nil || (msg.Document != nil && statementDocument(msg.Document)) {
		return "", "", false
	}
	text, caption := strings.TrimSpace(msg.Text), strings.TrimSpace(msg.Caption)
	if strings.HasPrefix(text, "/") || strings.HasPrefix(caption, "/") {
		return "", "", false
	}
	isPDF := pdfDocument(msg.Document)
	if isForwardedBankText(text, clockNow) || (!isPDF && isForwardedBankText(caption, clockNow)) {
		return "", "", false
	}

	raw := text
	if raw == "" {
		raw = caption
	}
	var filename string
	media := len(msg.Photo) > 0 || isPDF
	if doc := msg.Document; doc != nil {
		filename = doc.FileName
		switch strings.ToLower(filepath.Ext(filename)) {
		case ".jpg", ".jpeg", ".png", ".webp":
			media = true
		}
		media = media || strings.HasPrefix(doc.MimeType, "image/")
		if !media {
			return "", "", false
		}
	}

	obd := forwardOBD.FindStringSubmatch(raw)
	symptom := forwardSymptom.MatchString(raw)
	estimate := domain.ParseEstimate(raw)
	explicitEstimate := estimateMention.MatchString(raw + " " + filename)
	if explicitEstimate {
		if len(estimate.Rows) > 0 {
			return ForwardIntentEstimate, fmt.Sprintf("Позиций: %d · %s", len(estimate.Rows), domain.FormatRublesRU(estimate.Total)), true
		}
		return ForwardIntentEstimate, "", true
	}
	if !media {
		skus := 0
		for _, item := range domain.ParsePartsCart(raw).Items {
			if item.SKU != "" && !(obd != nil && strings.EqualFold(item.SKU, obd[1]) && (symptom || strings.EqualFold(raw, obd[1]))) {
				skus++
			}
		}
		if skus > 0 {
			return ForwardIntentPartsCart, fmt.Sprintf("Найдено деталей с артикулом: %d", skus), true
		}
	}
	works := 0
	for _, row := range estimate.Rows {
		if row.Amount > 0 && (domain.SuggestOperation(row.Name) != "" || forwardServiceWork.MatchString(row.Name)) {
			works++
		}
	}
	if works >= 2 ||
		(media && !receiptFileName.MatchString(caption+" "+filename) && forwardEstimateFile.MatchString(caption+" "+filename)) {
		if len(estimate.Rows) > 0 {
			return ForwardIntentEstimate, fmt.Sprintf("Позиций: %d · %s", len(estimate.Rows), domain.FormatRublesRU(estimate.Total)), true
		}
		return ForwardIntentEstimate, "", true
	}

	quick := ParseQuickExpense(raw, clockNow.Format(time.DateOnly))
	local := intake.ParseLocal(raw, domain.Manual, clockNow)
	clearExpense := local.IsItemizedReceipt() || reExplicitRub.MatchString(" "+raw+" ") ||
		(local.Amount > 0 && local.Category.Valid()) || (quick.Amount > 0 && quick.Category.Valid())
	if !media && !clearExpense {
		if obd != nil {
			return ForwardIntentSymptom, "Код ошибки " + strings.ToUpper(obd[1]), true
		}
		if symptom {
			return ForwardIntentSymptom, "", true
		}
	}

	if qr, ok := parsePastedReceiptQR(raw); ok {
		return ForwardIntentExpense, domain.FormatRublesRU(*qr.AmountKopecks), true
	}
	amount := quick.Amount
	if amount == 0 || local.IsItemizedReceipt() {
		amount = local.Amount
	}
	if amount > 0 {
		return ForwardIntentExpense, domain.FormatRublesRU(amount), true
	}
	if media || local.IsItemizedReceipt() {
		return ForwardIntentExpense, "", true
	}
	return "", "", false
}

func isForwardedBankText(text string, now time.Time) bool {
	_, qr := parsePastedReceiptQR(text)
	return !qr && banknotice.Parse(text, now).Kind != banknotice.Ordinary
}

func (s *chatSession) forwardDraft() (forwardRouteDraft, bool) {
	var draft forwardRouteDraft
	ok := s.state.Mode == domain.ChatModeClarifyExpense &&
		json.Unmarshal([]byte(s.state.DraftJSON), &draft) == nil && draft.ForwardRouter
	return draft, ok
}

func (s *chatSession) handleForwardedMessage(ctx context.Context, msg *models.Message) bool {
	if msg.ForwardOrigin == nil || s.state.Mode != domain.ChatModeIdle || s.state.PendingFilePath != nil {
		return false
	}
	date := s.bankMessageDate(msg)
	intent, summary, ok := classifyForwardedMessage(msg, date)
	if !ok {
		return false
	}
	if !s.requireCar(ctx, msg.ID) {
		return true
	}
	if (intent == ForwardIntentExpense || intent == ForwardIntentEstimate) && !s.allowRubleInput(ctx) {
		return true
	}
	draft := forwardRouteDraft{
		ForwardRouter: true, Intent: intent, Text: strings.TrimSpace(msg.Text), Caption: strings.TrimSpace(msg.Caption),
		ForwardDate: date.Format(time.RFC3339), MessageID: msg.ID, Summary: summary,
	}
	if len(msg.Photo) > 0 {
		draft.HasPhoto = true
		draft.PhotoFileID = msg.Photo[len(msg.Photo)-1].FileID
	}
	if doc := msg.Document; doc != nil {
		draft.DocFileID, draft.DocFileName, draft.DocMimeType = doc.FileID, doc.FileName, doc.MimeType
	}

	if len(s.allCars) > 1 {
		if car, rest, matched := matchCarPrefix(s.allCars, draft.payloadText()); matched {
			if car.ID != s.active.ID {
				s.bankReply(ctx, msg.ID, OutgoingMessage{Text: "Выберите указанную машину через /cars и перешлите сообщение ещё раз."})
				return true
			}
			if draft.Text != "" {
				draft.Text = rest
			} else {
				draft.Caption = rest
			}
		}
	}
	if !s.forwardIntentAllowed(draft, intent) {
		s.bankReply(ctx, msg.ID, OutgoingMessage{Text: "Импортировать детали в план покупки может только владелец машины."})
		return true
	}
	s.sendForwardRouterPreview(ctx, draft)
	return true
}

func (d forwardRouteDraft) payloadText() string {
	if d.Text != "" {
		return d.Text
	}
	return d.Caption
}

func (s *chatSession) forwardIntentAllowed(draft forwardRouteDraft, intent ForwardIntent) bool {
	switch intent {
	case ForwardIntentEstimate, ForwardIntentExpense:
		return domain.LedgerCurrency(s.active.Currency) == "RUB"
	case ForwardIntentPartsCart:
		return !draft.HasPhoto && draft.DocFileID == "" && s.active.AccessRole == domain.RoleOwner
	case ForwardIntentSymptom:
		return !draft.HasPhoto && draft.DocFileID == ""
	default:
		return false
	}
}

var forwardActions = []struct {
	intent  ForwardIntent
	heading string
	primary string
	label   string
}{
	{ForwardIntentExpense, "🧾 <b>Похоже на расход / чек</b>", "Обработать расход", "Расход"},
	{ForwardIntentEstimate, "📊 <b>Похоже на смету СТО</b>", "Проверить смету", "Смета"},
	{ForwardIntentPartsCart, "🧩 <b>Похоже на корзину запчастей</b>", "Добавить детали", "Запчасти"},
	{ForwardIntentSymptom, "🩺 <b>Похоже на симптом</b>", "Записать симптом", "Симптом"},
}

func (s *chatSession) sendForwardRouterPreview(ctx context.Context, draft forwardRouteDraft) {
	var heading string
	var primary, alternatives []InlineButton
	for _, action := range forwardActions {
		if !s.forwardIntentAllowed(draft, action.intent) {
			continue
		}
		button := InlineButton{Text: action.label, CallbackData: "fwd:run:" + string(action.intent)}
		if action.intent == draft.Intent {
			heading = action.heading
			button.Text, button.Style = "✅ "+action.primary, "primary"
			primary = []InlineButton{button}
		} else {
			alternatives = append(alternatives, button)
		}
	}
	preview := draft.payloadText()
	if preview == "" {
		preview = draft.DocFileName
	}
	if preview == "" && draft.HasPhoto {
		preview = "Фото"
	}
	if preview != "" {
		heading += "\n" + quoteBlock(escapeHTML(truncateRunes(preview, 240)))
	}
	if draft.Summary != "" {
		heading += "\n" + escapeHTML(draft.Summary)
	}
	buttons := [][]InlineButton{primary, alternatives, {{Text: "Отмена", CallbackData: "fwd:cancel"}}}
	draft.PromptMessageID = s.publish(ctx, s.state.ChatID, 0, OutgoingMessage{Text: heading, HTML: true, Buttons: buttons})
	if draft.PromptMessageID <= 0 {
		return
	}
	raw, _ := json.Marshal(draft)
	state := s.state
	state.Mode, state.DraftJSON = domain.ChatModeClarifyExpense, string(raw)
	// Save the draft and claim the forwarded message in the same transaction.
	if err := s.intake.SaveTelegramDraft(ctx, state, draft.MessageID); err != nil {
		if !errors.Is(err, store.ErrTelegramMessageProcessed) {
			slog.Error("save forwarded message draft", "error", err)
		}
		s.publish(ctx, state.ChatID, draft.PromptMessageID, OutgoingMessage{Text: "Не удалось открыть черновик. Перешлите сообщение ещё раз."})
	}
}

func (s *chatSession) handleForwardCallback(ctx context.Context, cb *models.CallbackQuery, data string) bool {
	if !strings.HasPrefix(data, "fwd:") {
		return false
	}
	answer := func(text string) { _ = s.messenger.AnswerCallback(ctx, cb.ID, text) }
	draft, ok := s.forwardDraft()
	if !ok || draft.PromptMessageID != cb.Message.Message.ID {
		answer("Подтверждение устарело.")
		return true
	}
	cancel := data == "fwd:cancel"
	value, run := strings.CutPrefix(data, "fwd:run:")
	intent := ForwardIntent(value)
	if !cancel && (!run || !s.forwardIntentAllowed(draft, intent)) {
		answer("Действие недоступно.")
		return true
	}
	idle := s.state.WithoutDraft()
	if err := s.intake.SaveTelegramDraft(ctx, idle, 0); err != nil {
		slog.Error("clear forwarded message draft", "error", err)
		answer("Не удалось закрыть черновик. Попробуйте ещё раз.")
		return true
	}
	s.state = idle
	answer("")
	if cancel {
		s.publish(ctx, idle.ChatID, draft.PromptMessageID, OutgoingMessage{Text: "Пересылка отменена."})
		return true
	}
	s.publish(ctx, idle.ChatID, draft.PromptMessageID, OutgoingMessage{Text: "Пересылка подтверждена."})

	date, err := time.Parse(time.RFC3339, draft.ForwardDate)
	if err != nil {
		date = s.clock()
	}
	// The original message ID was claimed with the preview. Downstream saves
	// use ID zero because the callback has already consumed the draft.
	msg := &models.Message{Chat: models.Chat{ID: idle.ChatID}, Caption: draft.Caption, Date: int(date.Unix())}
	if draft.HasPhoto {
		msg.Photo = []models.PhotoSize{{FileID: draft.PhotoFileID}}
	}
	if draft.DocFileID != "" {
		msg.Document = &models.Document{FileID: draft.DocFileID, FileName: draft.DocFileName, MimeType: draft.DocMimeType}
	}
	if (intent == ForwardIntentEstimate || intent == ForwardIntentExpense) && (draft.HasPhoto || msg.Document != nil) {
		s.handleFileMessage(ctx, idle.ChatID, msg, intent == ForwardIntentEstimate)
		return true
	}
	text := draft.payloadText()
	switch intent {
	case ForwardIntentPartsCart:
		s.importPartsCart(ctx, text, draft.MessageID)
	case ForwardIntentEstimate:
		if header := estimateHeading.FindStringIndex(text); header != nil && header[0] == 0 {
			text = strings.TrimSpace(text[header[1]:])
		}
		s.reviewEstimate(ctx, text)
	case ForwardIntentSymptom:
		s.recordSymptom(ctx, msg, text)
	case ForwardIntentExpense:
		s.handleEntryTextAt(ctx, text, 0, date, true)
	}
	return true
}
