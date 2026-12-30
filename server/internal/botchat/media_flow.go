package botchat

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"checkin/server/internal/banknotice"
	"checkin/server/internal/domain"
	"checkin/server/internal/intake"
	"checkin/server/internal/photopreview"
	"checkin/server/internal/receipts"
	"checkin/server/internal/uploads"
	"github.com/go-telegram/bot/models"
)

func (s *chatSession) handleDraftOrMedia(ctx context.Context, msg *models.Message) bool {
	chatID := msg.Chat.ID
	if _, pending := s.forwardDraft(); pending && (len(msg.Photo) > 0 || msg.Document != nil || msg.Voice != nil || msg.Audio != nil) {
		s.reply(ctx, chatID, OutgoingMessage{Text: "Подтвердите пересылку кнопкой или закройте её через /cancel."})
		return true
	}
	if s.enqueueAlbum(ctx, msg) {
		return true
	}
	if s.handleEstimateMessage(ctx, msg) || s.handleBankMessage(ctx, msg) || s.handleSymptomMedia(ctx, msg) || s.handleForwardedMessage(ctx, msg) {
		return true
	}
	if draft, ok := s.state.MissedFuelDraft(); ok {
		phrase := chatPhrase(msg.Text)
		if phrase != "/cancel" && phrase != "отмена" && phrase != "отмени" && phrase != "отменить" {
			s.handleFuelAmount(ctx, msg, draft)
			return true
		}
	}
	if len(msg.Photo) > 0 || msg.Document != nil {
		if !s.requireCar(ctx, msg.ID) {
			return true
		}
		switch {
		case pdfDocument(msg.Document), odometerCaption(msg.Caption):
			s.handleFileMessage(ctx, chatID, msg, false)
		case s.answerRequest(ctx, strings.TrimSpace(msg.Caption), msg.ID):
		case s.state.Mode == domain.ChatModeIdle && len(msg.Photo) > 0 && s.handleParkingMessage(ctx, msg, ""):
		default:
			s.handleFileMessage(ctx, chatID, msg, false)
		}
		return true
	}
	if msg.Voice != nil || msg.Audio != nil {
		if s.requireCar(ctx, msg.ID) {
			s.handleVoiceMessage(ctx, chatID, msg)
		}
		return true
	}
	return false
}

type telegramFile struct {
	messageID   int
	name        string
	data        []byte
	contentType string
	document    *models.Document
}

func (s *chatSession) handleFileMessage(ctx context.Context, chatID int64, msg *models.Message, estimate bool) {
	s.handleFiles(ctx, chatID, []*models.Message{msg}, estimate)
}

func (s *chatSession) handleFiles(ctx context.Context, chatID int64, msgs []*models.Message, estimate bool) {
	if len(msgs) == 0 || msgs[0] == nil {
		return
	}
	var caption string
	for _, msg := range msgs {
		if msg == nil || caption != "" {
			continue
		}
		caption = strings.TrimSpace(msg.Caption)
	}
	if len(s.allCars) > 1 {
		if car, rest, matched := matchCarPrefix(s.allCars, caption); matched {
			if car.ID != s.active.ID {
				s.reply(ctx, chatID, OutgoingMessage{Text: "Для отправки файла в другую машину выберите её через /cars и отправьте файл ещё раз."})
				return
			}
			caption = rest
		}
	}

	fileError := func(reason string) {
		if estimate {
			reason += " Для проверки пришлите файл с подписью «Смета» или начните текст со слова «Смета»."
		}
		s.reply(ctx, chatID, OutgoingMessage{Text: reason})
	}
	files := make([]telegramFile, 0, len(msgs))
	for _, msg := range msgs {
		if msg == nil {
			continue
		}
		var fileID, origName string
		if len(msg.Photo) > 0 {
			best := msg.Photo[len(msg.Photo)-1]
			fileID = best.FileID
			origName = "receipt.jpg"
		} else if msg.Document != nil {
			fileID = msg.Document.FileID
			origName = msg.Document.FileName
		}
		data, downloadedName, err := s.messenger.DownloadFile(ctx, fileID, domain.MaxAttachmentBytes)
		if err != nil {
			if errors.Is(err, errTelegramFileTooLarge) {
				fileError("Файл больше 10 МБ. Отправьте файл меньшего размера.")
				return
			}
			slog.Error("download telegram attachment", "error", err)
			fileError("Не удалось загрузить файл из Telegram. Отправьте его ещё раз.")
			return
		}
		if len(data) == 0 {
			fileError("Получен пустой файл. Отправьте фото или документ ещё раз.")
			return
		}
		if origName == "" {
			origName = downloadedName
		}
		contentType := http.DetectContentType(data)
		if !domain.ValidAttachmentContentType(contentType) {
			fileError("Такой формат файла не подходит. Отправьте фото или документ PDF.")
			return
		}
		files = append(files, telegramFile{
			messageID: msg.ID, name: origName, data: data, contentType: contentType, document: msg.Document,
		})
	}
	if len(files) == 0 {
		return
	}
	primary := files[0]
	origName, contentType := primary.name, primary.contentType
	messageID := primary.messageID

	panel := len(files) == 1 && !estimate && contentType != "application/pdf" && odometerCaption(caption)
	var parts []string
	var extractErr error
	for _, file := range files {
		var pageText string
		var err error
		if panel {
			pageText, err = s.intakeEngine.DashboardText(ctx, file.data)
		} else {
			pageText, err = s.intakeEngine.DocumentText(ctx, file.data, file.contentType)
		}
		if ctx.Err() != nil {
			return
		}
		if errors.Is(err, receipts.ErrBusy) || errors.Is(err, intake.ErrPDFBusy) {
			fileError("Сейчас распознаётся другой файл. Отправьте файл ещё раз чуть позже или введите расход текстом.")
			return
		}
		if strings.TrimSpace(pageText) != "" {
			parts = append(parts, strings.TrimSpace(pageText))
		} else if err != nil && extractErr == nil {
			extractErr = err
		}
	}
	text := strings.Join(parts, "\n")
	if len(files) > 1 && extractErr != nil {
		fileError("Не удалось распознать одну из страниц альбома. Отправьте чёткие фото по одному или повторите отправку.")
		return
	}
	if text != "" {
		extractErr = nil
	}
	if estimate || estimateHeading.MatchString(text) {
		if !estimate && !s.consumeEstimate(ctx, messageID) {
			return
		}
		if banknotice.IsStatement(origName) || banknotice.IsStatement(text) {
			s.sendStatementImport(ctx, messageID)
			return
		}
		if extractErr != nil {
			text = ""
		}
		s.reviewEstimate(ctx, text)
		return
	}
	if contentType == "application/pdf" {
		if isStatementFileName(origName) || banknotice.IsStatement(text) {
			s.sendStatementImport(ctx, messageID)
			return
		}
	} else if s.handleBankText(ctx, text, messageID) {
		return
	} else if (panel || caption == "") && s.handleOdometerPhoto(ctx, messageID, text, panel, primary.data) {
		return
	}
	if pdfDocument(primary.document) && (s.handleBankText(ctx, caption, messageID) || s.answerRequest(ctx, caption, messageID)) {
		return
	}
	if !s.allowRubleInput(ctx) {
		return
	}
	data, contentType, err := photopreview.StripMetadata(ctx, primary.data, contentType)
	if err != nil {
		s.reply(ctx, chatID, OutgoingMessage{Text: "Не удалось обработать изображение. Попробуйте отправить другое фото."})
		return
	}
	relPath := filepath.ToSlash(filepath.Join(s.uploadNamespace(), "attachments", "att-"+rand.Text()+uploads.ExtensionForContentType(contentType)))
	if _, err := s.files.Put(relPath, bytes.NewReader(data), domain.MaxAttachmentBytes); err != nil {
		slog.Error("write telegram attachment", "error", err)
		s.reply(ctx, chatID, OutgoingMessage{Text: "Не удалось сохранить файл. Попробуйте ещё раз."})
		return
	}

	state := s.state
	previousFile := state.PendingFilePath
	sizeBytes := int64(len(data))
	cleanName := cleanFileName(origName, contentType)
	state.PendingFilePath = &relPath
	state.PendingFileName = &cleanName
	state.PendingContentType = &contentType
	state.PendingSizeBytes = &sizeBytes

	photoText := text
	var current ParsedExpense
	_ = json.Unmarshal([]byte(state.DraftJSON), &current)
	finishDraft := func(saved bool) {
		if !saved {
			s.removeFile(relPath)
		} else if previousFile != nil {
			s.removeFile(*previousFile)
		}
	}
	offerReceiptAI := func(local receipts.Draft, draft ParsedExpense) bool {
		if contentType == "application/pdf" || (state.Mode == domain.ChatModeConfirmTemplate && current.TemplateID != nil) ||
			!s.receiptNeedsAI(local, draft) {
			return false
		}
		sanitized := s.receiptAIText(local, photoText)
		useVision := sanitized == "" && s.receiptCanUseVision(local, photoText)
		if sanitized == "" && !useVision {
			return false
		}
		draft = s.receiptManualDraft(local, draft)
		finishDraft(s.publishExpensePreviewWithReceiptAI(ctx, state, draft, "", messageID, sanitized, useVision))
		return true
	}
	if s.intakeEngine != nil && state.Mode != domain.ChatModeConfirmTemplate && extractErr == nil {
		if caption != "" {
			text += "\n" + caption
		}
		parsed := intake.ParseLocal(text, domain.Photo, s.clock())
		if contentType != "application/pdf" {
			// A kilometre marker can be part of a petrol station address.
			// For a receipt only use mileage supplied in the caption.
			if parsed.OdometerKm != nil && !parsed.IsWorkOrder && len(parsed.Works) == 0 && len(parsed.Parts) == 0 {
				parsed.OdometerKm = intake.ParseLocal(caption, domain.Photo, s.clock()).OdometerKm
			}
			if scanner, ok := s.receipts.(qrScanner); ok && parsed.IsItemizedReceipt() {
				// Reuse the OCR rows, but reconcile their prices against the fiscal QR.
				for _, file := range files {
					if file.contentType == "application/pdf" {
						continue
					}
					if qr, err := scanner.ScanQR(ctx, file.data); err == nil && qr.Source == domain.QR && qr.AmountKopecks != nil && qr.Date != nil {
						parsed.Amount, parsed.Date, parsed.Source = *qr.AmountKopecks, *qr.Date, domain.QR
						break
					}
				}
			}
		}
		if parsed.IsItemizedReceipt() || intake.Confident(parsed) {
			if contentType != "application/pdf" && s.canUseClubAI() && (s.ai.HasAssistant() || s.ai.HasVision()) &&
				!parsed.IsWorkOrder && len(parsed.Works) == 0 && len(parsed.Parts) == 0 {
				local := receipts.ExtractText(photoText, s.clock())
				local.NeedsReview = parsed.ReceiptNeedsReview
				date := ParseQuickExpense(caption, s.clock().Format(time.DateOnly)).Date
				if parsed.Source == domain.QR || local.Date != nil || parsed.Date != s.clock().Format(time.DateOnly) {
					date = parsed.Date
				}
				if parsed.Source == domain.QR {
					local.AmountKopecks, local.Date = &parsed.Amount, &parsed.Date
				}
				if offerReceiptAI(local, ParsedExpense{
					Amount: parsed.Amount, Category: parsed.Category, Date: date, Source: parsed.Source,
					Comment: parsed.Comment, LitersML: parsed.LitersML, OdometerKm: parsed.OdometerKm,
				}) {
					return
				}
			}
			if !s.saveDocument(ctx, state, messageID, parsed) {
				s.removeFile(relPath)
			}
			return
		}
	}

	var draft ParsedExpense
	if caption != "" {
		draft = ParseQuickExpense(caption, s.clock().Format(time.DateOnly))
	}
	if state.Mode == domain.ChatModeClarifyExpense {
		draft = MergeDraft(current, draft)
	}

	recognized := false
	var receiptResult receipts.Draft
	if s.receipts != nil && contentType != "application/pdf" && !(draft.Amount > 0 && draft.Category.Valid()) {
		result, err := s.recognizePhoto(ctx, primary.data, photoText, panel, extractErr)
		receiptResult = result
		if err == nil {
			if draft.Amount == 0 && result.AmountKopecks != nil {
				draft.Amount = *result.AmountKopecks
				recognized = true
			}
			if draft.Date == "" && result.Date != nil {
				draft.Date = *result.Date
				recognized = true
			}
			if recognized && result.Source == domain.QR {
				draft.Source = domain.QR
			}
			if result.NeedsReview || len(result.Items) > 0 {
				parsed := intake.FromReceipt(result, domain.Photo, s.clock())
				candidate := draft
				candidate.Category, candidate.Comment, candidate.LitersML = result.Category, result.Comment, result.LitersML
				if offerReceiptAI(result, candidate) {
					return
				}
				parsed.OdometerKm = draft.OdometerKm
				if !s.saveDocument(ctx, state, messageID, parsed) {
					s.removeFile(relPath)
				}
				return
			}
		} else if ctx.Err() != nil {
			s.removeFile(relPath)
			return
		}
	}

	candidate := draft
	if !candidate.Category.Valid() {
		candidate.Category, candidate.Comment, candidate.LitersML = receiptResult.Category, receiptResult.Comment, receiptResult.LitersML
	}
	if offerReceiptAI(receiptResult, candidate) {
		return
	}

	if state.Mode == domain.ChatModeConfirmTemplate && current.TemplateID != nil {
		draft = ApplyTemplateEdit(current, draft)
	}

	var saved bool
	if draft.TemplateID != nil || recognized {
		saved = s.publishExpensePreview(ctx, state, draft, "", messageID)
	} else {
		state.Mode = domain.ChatModePendingPhoto
		draft.PromptMessageID = 0
		saved = s.processDraft(ctx, state, draft, messageID)
	}
	finishDraft(saved)
}

func cleanFileName(name, ct string) string {
	base := filepath.Base(strings.TrimSpace(name))
	if base == "" || base == "." || base == "/" {
		return "receipt" + uploads.ExtensionForContentType(ct)
	}
	return base
}
