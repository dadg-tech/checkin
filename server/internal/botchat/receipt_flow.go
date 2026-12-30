package botchat

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/url"
	"strings"

	"checkin/server/internal/domain"
	"checkin/server/internal/intake"
	"checkin/server/internal/receipts"
	"checkin/server/internal/store"
)

func (s *chatSession) saveIntake(ctx context.Context, chatID int64, messageID int, data domain.IntakeData, attachment *domain.Attachment) bool {
	if intakeHasMoney(data) && !s.allowRubleInput(ctx) {
		return false
	}
	usesPending := attachment != nil && s.state.PendingFilePath != nil && attachment.FilePath == *s.state.PendingFilePath
	if data.IsItemizedReceipt() && !usesPending && (s.state.Mode == domain.ChatModeConfirmTemplate || s.state.PendingFilePath != nil && attachment == nil) {
		s.reply(ctx, chatID, OutgoingMessage{Text: "Покупки из чека нужно записать отдельно. Закройте черновик через /cancel и пришлите чек ещё раз."})
		return false
	}
	var flow string
	if data.Amount > 0 || data.IsItemizedReceipt() {
		var draft ParsedExpense
		if usesPending {
			_ = json.Unmarshal([]byte(s.state.DraftJSON), &draft)
		}
		flow = expenseFlow(draft, messageID)
		ctx = s.startExpenseTracking(ctx, flow)
	}
	result, err := s.intake.SaveTelegramIntake(ctx, chatID, messageID, data, attachment)
	if err != nil {
		if flow != "" && !errors.Is(err, store.ErrTelegramMessageProcessed) {
			s.trackRetention(ctx, store.RetentionExpenseSaveFailed, flow, "")
		}
		if s.replyFuelOnly(ctx, err) {
			return false
		}
		if s.replyMediaQuota(ctx, err) {
			return false
		}
		var validation *domain.ValidationError
		if errors.As(err, &validation) && validation.Field == "receiptItems" {
			s.reply(ctx, chatID, OutgoingMessage{Text: validation.Message})
		} else if !errors.Is(err, store.ErrTelegramMessageProcessed) {
			slog.Error("save telegram intake", "error", err)
			s.reply(ctx, chatID, OutgoingMessage{Text: "Не удалось сохранить запись. Попробуйте ещё раз."})
		}
		return false
	}
	if previousFile := s.state.PendingFilePath; previousFile != nil && !usesPending {
		s.removeFile(*previousFile)
	}
	saved := s.state.WithoutDraft()
	saved.LastIntakeBatchID = &result.BatchID
	saved.LastAttachmentID = nil
	saved.LastExpenseID = nil
	if result.Expense != nil {
		saved.LastExpenseID = &result.Expense.ID
	}
	s.state = saved
	s.reply(ctx, chatID, s.intakeSaved(ctx, result, data))
	return true
}

func parsePastedReceiptQR(text string) (receipts.Draft, bool) {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" || len(trimmed) > 4096 || strings.HasPrefix(trimmed, "/") || reminderPrefix.MatchString(trimmed) {
		return receipts.Draft{}, false
	}
	// Only a message that is itself a QR payload or link counts. Text that
	// merely mentions fiscal-looking query parameters must stay ordinary input.
	if len(strings.Fields(trimmed)) != 1 {
		return receipts.Draft{}, false
	}
	token := strings.Trim(trimmed, "<>\"'«»()[]{}")
	token = strings.TrimRight(token, ".,;!")
	candidate := token
	if strings.HasPrefix(strings.ToLower(token), "http://") || strings.HasPrefix(strings.ToLower(token), "https://") {
		link, err := url.Parse(token)
		if err != nil || (link.Scheme != "http" && link.Scheme != "https") || link.Host == "" {
			return receipts.Draft{}, false
		}
		candidate = link.RawQuery
	} else if strings.ContainsAny(token, ":/?#") {
		return receipts.Draft{}, false
	}
	if !hasFullFiscalQRParams(candidate) {
		return receipts.Draft{}, false
	}
	if draft, err := receipts.ParseQR(candidate); err == nil {
		return draft, true
	}
	return receipts.Draft{}, false
}

func hasFullFiscalQRParams(raw string) bool {
	fields, err := url.ParseQuery(raw)
	if err != nil {
		return false
	}
	for _, field := range [...]string{"t", "s", "fn", "i", "fp"} {
		values := fields[field]
		if len(values) != 1 || strings.TrimSpace(values[0]) == "" {
			return false
		}
	}
	return true
}

func (s *chatSession) recognizePhoto(ctx context.Context, data []byte, text string, panel bool, extractErr error) (receipts.Draft, error) {
	scanner, ok := s.receipts.(qrScanner)
	if !ok || panel || errors.Is(extractErr, intake.ErrNoText) {
		return s.receipts.Recognize(ctx, data)
	}
	// The normal photo pass already ran Tesseract. Keep the QR authoritative
	// and avoid retrying OCR even if the first attempt timed out.
	qr, err := scanner.ScanQR(ctx, data)
	if err != nil || extractErr != nil {
		return qr, err
	}
	photo := receipts.ExtractText(text, s.clock())
	if qr.Source != domain.QR {
		return photo, nil
	}
	qr.Items, qr.NeedsReview = photo.Items, photo.NeedsReview
	return qr, nil
}
