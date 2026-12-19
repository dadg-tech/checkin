package botchat

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"strings"
	"time"
	"unicode/utf8"

	"checkin/server/internal/ai"
	"checkin/server/internal/banknotice"
	"checkin/server/internal/domain"
	"checkin/server/internal/intake"
	"checkin/server/internal/receipts"
	"github.com/go-telegram/bot/models"
)

func (s *chatSession) receiptAIText(local receipts.Draft, photoText string) string {
	if !s.canUseClubAI() || !s.ai.HasAssistant() || local.Rejected {
		return ""
	}
	text := strings.TrimSpace(photoText)
	if strings.TrimSpace(local.OCRText) != "" {
		text = strings.TrimSpace(local.OCRText)
	}
	if text == "" || banknotice.IsStatement(text) || receipts.ExtractText(text, s.clock()).Rejected {
		return ""
	}
	text = strings.TrimSpace(ai.RedactPII(text))
	if !utf8.ValidString(text) || strings.ContainsRune(text, 0) || ai.ContainsDocumentPII(text) {
		return ""
	}
	return truncateRunes(text, 6000)
}

func (s *chatSession) receiptCanUseVision(local receipts.Draft, photoText string) bool {
	if !s.canUseClubAI() || !s.ai.HasVision() || local.Rejected {
		return false
	}
	text := strings.TrimSpace(photoText)
	if text != "" && (banknotice.IsStatement(text) || receipts.ExtractText(text, s.clock()).Rejected) {
		return false
	}
	return true
}

func (s *chatSession) receiptNeedsAI(local receipts.Draft, draft ParsedExpense) bool {
	if local.NeedsReview || draft.Amount <= 0 || draft.Date == "" || !receiptHasCategory(local, draft) {
		return true
	}
	if draft.Category == domain.Fuel && draft.LitersML == nil {
		return true
	}
	if len(local.Items) > 0 && !s.receiptItemsReconcile(local, draft) {
		return true
	}
	return false
}

func (s *chatSession) receiptItemsReconcile(local receipts.Draft, draft ParsedExpense) bool {
	split := intake.FromReceipt(local, domain.Photo, s.clock())
	split.Amount = draft.Amount
	_, err := split.Expenses()
	return err == nil
}

func (s *chatSession) refineReceipt(ctx context.Context, cb *models.CallbackQuery, token string) {
	if !s.allowRubleCallback(ctx, cb.ID) {
		return
	}
	if !s.canUseClubAI() {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Уточнение через ИИ недоступно.")
		return
	}
	entry, ok := s.takeOCRAI(receiptAI, token)
	state := s.state
	var local ParsedExpense
	if !ok || state.Mode != domain.ChatModeConfirmTemplate || state.PendingFilePath == nil ||
		json.Unmarshal([]byte(state.DraftJSON), &local) != nil || local.PreviewID != entry.previewID {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Кнопка устарела. Используйте текущий черновик или отправьте чек ещё раз.")
		return
	}
	if entry.useVision && !s.ai.HasVision() || !entry.useVision && !s.ai.HasAssistant() {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Уточнение через ИИ недоступно.")
		return
	}
	_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
	today := s.clock().Format(time.DateOnly)
	var (
		result ai.ReceiptAIResult
		err    error
	)
	if entry.useVision {
		rc, openErr := s.files.Open(*state.PendingFilePath)
		if openErr != nil {
			s.replyAIError(ctx, ai.ErrVisionPhoto)
			return
		}
		photoBytes, readErr := io.ReadAll(io.LimitReader(rc, ai.MaxVisionPhotoBytes+1))
		_ = rc.Close()
		if readErr != nil || len(photoBytes) == 0 || len(photoBytes) > ai.MaxVisionPhotoBytes {
			s.replyAIError(ctx, ai.ErrVisionPhoto)
			return
		}
		result, _, err = s.ai.ParseReceiptImage(ctx, s.aiScope(), ai.ReceiptImageInput{
			Photo: bytes.NewReader(photoBytes), Today: today,
		})
	} else {
		result, _, err = s.ai.ParseReceiptText(ctx, s.aiScope(), ai.ReceiptAIInput{Text: entry.text, Today: today})
	}
	if err != nil {
		s.replyAIError(ctx, err)
		return
	}

	date := local.Date
	if result.Date != nil {
		date = *result.Date
	}
	notice := ""
	if len(result.Warnings) > 0 {
		notice = result.Warnings[0] + " Проверьте данные перед сохранением."
	}
	// Preserve reconciled itemized splits when AI only fills missing metadata (such as the receipt date).
	if len(local.ReceiptItems) > 0 && local.Amount > 0 {
		draft := local
		draft.Date = date
		draft.PromptMessageID = cb.Message.Message.ID
		if result.AmountKopecks != nil && *result.AmountKopecks != local.Amount && notice == "" {
			notice = "Итоговая сумма позиций сохранена — проверьте данные перед сохранением."
		}
		s.publishExpensePreview(ctx, state, draft, notice, 0)
		return
	}
	if result.AmountKopecks == nil {
		s.replyAIError(ctx, ai.ErrUpstream)
		return
	}

	expense := domain.NewExpense(date)
	if date == "" {
		expense.Date = today
	}
	expense.Category, expense.Amount, expense.Comment = result.Category, *result.AmountKopecks, result.Comment
	// Keep only mileage supplied locally by the sender. Receipt OCR may contain a kilometre marker in an address.
	expense.LitersML, expense.OdometerKm = result.LitersML, local.OdometerKm
	if domain.PrepareExpense(&expense) != nil {
		s.replyAIError(ctx, ai.ErrUpstream)
		return
	}
	draft := ParsedExpense{
		Category: expense.Category, Amount: expense.Amount, Comment: expense.Comment,
		LitersML: expense.LitersML, OdometerKm: expense.OdometerKm, Date: date,
		Source: domain.Photo, TemplateKey: local.TemplateKey, PromptMessageID: cb.Message.Message.ID,
	}
	s.publishExpensePreview(ctx, state, draft, notice, 0)
}

func (s *chatSession) receiptManualDraft(local receipts.Draft, draft ParsedExpense) ParsedExpense {
	if local.NeedsReview {
		// The printed total may include purchases that do not belong in the car journal.
		draft.Amount, draft.LitersML = 0, nil
	} else if len(local.Items) > 0 {
		split := intake.FromReceipt(local, domain.Photo, s.clock())
		split.Amount = draft.Amount
		if _, err := split.Expenses(); err != nil {
			draft.Amount, draft.LitersML = 0, nil
		} else {
			if draft.Date == "" {
				draft.Date = split.Date
			}
			draft.Source = split.Source
			draft.ReceiptItems = append([]domain.ReceiptItem(nil), local.Items...)
			for i, item := range draft.ReceiptItems {
				if item.Personal {
					draft.ReceiptItems[i].Name = ""
				}
			}
		}
	}
	return draft
}

func receiptHasCategory(local receipts.Draft, draft ParsedExpense) bool {
	if len(local.Items) == 0 {
		return draft.Category.Valid()
	}
	for _, item := range local.Items {
		if !item.Personal && !item.Category.Valid() {
			return false
		}
	}
	return true
}
