package botchat

import (
	"context"
	"errors"
	"log/slog"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/intake"
	"github.com/go-telegram/bot/models"
)

func (s *chatSession) handleVoiceMessage(ctx context.Context, chatID int64, msg *models.Message) {
	if !s.intakeEngine.CanTranscribe() {
		s.sendExamples(ctx, "Сейчас не могу разобрать голосовое. Напишите текстом. Чтобы сохранить звук машины, нажмите /symptom и пришлите запись ещё раз.")
		return
	}
	if host, key := s.intakeEngine.VoiceDisclosure(); key != "" {
		s.reply(ctx, chatID, OutgoingMessage{
			Text:    "Для расшифровки отправим весь аудиофайл в " + host + ". Подпись и данные гаража останутся в Чек-ине. Вы можете вместо этого написать текстом.",
			ReplyTo: msg.ID,
			Buttons: [][]InlineButton{{
				{Text: "Отправить аудио", CallbackData: "voice:send:" + key},
				{Text: "Не отправлять", CallbackData: "voice:decline:" + key},
			}},
		})
		return
	}
	s.processVoiceMessage(ctx, chatID, msg, "")
}

func (s *chatSession) confirmVoiceTransfer(ctx context.Context, cb *models.CallbackQuery) {
	prompt := cb.Message.Message
	original := prompt.ReplyToMessage
	action, key, _ := strings.Cut(strings.TrimPrefix(cb.Data, "voice:"), ":")
	_, expected := s.intakeEngine.VoiceDisclosure()
	age := s.clock().Sub(time.Unix(int64(prompt.Date), 0))
	if expected == "" || key != expected || (action != "send" && action != "decline") ||
		prompt.ID <= 0 || age < 0 || age > 15*time.Minute || original == nil || original.ID <= 0 ||
		original.From == nil || original.From.ID != cb.From.ID || original.Chat.ID != s.state.ChatID ||
		(original.Voice == nil && original.Audio == nil) {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Разрешение устарело. Пришлите аудио ещё раз.")
		return
	}
	claimed, err := s.store.ClaimTelegramMessage(ctx, s.state.ChatID, original.ID)
	if err != nil || !claimed {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Эта запись уже обработана или недоступна. Пришлите аудио ещё раз.")
		return
	}
	_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
	if action == "decline" {
		s.publish(ctx, s.state.ChatID, prompt.ID, OutgoingMessage{Text: "Аудио не отправлено. Напишите текстом."})
		return
	}
	s.publish(ctx, s.state.ChatID, prompt.ID, OutgoingMessage{Text: "Расшифровываю аудио."})
	msg := *original
	// The original message ID has already been claimed for this transfer.
	msg.ID = prompt.ID
	s.processVoiceMessage(ctx, s.state.ChatID, &msg, key)
}

func (s *chatSession) processVoiceMessage(ctx context.Context, chatID int64, msg *models.Message, consentKey string) {
	fileID, contentType := "", "audio/ogg"
	if msg.Voice != nil {
		fileID = msg.Voice.FileID
		if msg.Voice.MimeType != "" {
			contentType = msg.Voice.MimeType
		}
	} else if msg.Audio != nil {
		fileID = msg.Audio.FileID
		if msg.Audio.MimeType != "" {
			contentType = msg.Audio.MimeType
		}
	}
	data, _, err := s.messenger.DownloadFile(ctx, fileID, domain.MaxAttachmentBytes)
	if err != nil {
		if errors.Is(err, errTelegramFileTooLarge) {
			s.reply(ctx, chatID, OutgoingMessage{Text: "Голосовое сообщение больше 10 МБ. Отправьте запись меньшего размера."})
			return
		}
		slog.Error("download telegram voice", "error", err)
		s.reply(ctx, chatID, OutgoingMessage{Text: "Не удалось загрузить голосовое сообщение. Попробуйте ещё раз."})
		return
	}
	var text string
	aiTranscript := ""
	if consentKey != "" {
		raw, transcribeErr := s.intakeEngine.TranscribeExternalVoice(ctx, consentKey, data, contentType, "", s.ai.RecordExternalMetric)
		if transcribeErr == nil {
			aiTranscript = strings.TrimSpace(raw)
			text = appendLocalCaption(aiTranscript, msg.Caption)
		}
		err = transcribeErr
	} else {
		text, err = s.intakeEngine.TranscribeVoice(ctx, data, contentType, msg.Caption)
	}
	if err != nil {
		slog.Error("transcribe telegram voice", "error", err)
		s.sendExamples(ctx, "Не удалось разобрать голосовое. Повторите или напишите текстом.")
		return
	}
	if s.handleEstimateMessage(ctx, &models.Message{Text: text, ID: msg.ID}) ||
		s.handleBankText(ctx, text, msg.ID) || s.answerRequest(ctx, text, msg.ID) {
		return
	}
	parsed := intake.ParseLocal(text, domain.Voice, s.clock())
	parsed.Transcript = text
	if parsed.IsItemizedReceipt() {
		s.saveIntake(ctx, chatID, msg.ID, parsed, nil)
		return
	}
	if parsed.IsWorkOrder || len(parsed.Works) > 0 || len(parsed.Parts) > 0 {
		s.saveIntake(ctx, chatID, msg.ID, parsed, nil)
		return
	}
	today := s.clock().Format(time.DateOnly)
	if consentKey != "" && s.canUseClubAI() && s.ai != nil && s.ai.HasAssistant() {
		if drafts, err := s.ai.ParseVoiceExpenses(ctx, s.aiScope(), aiTranscript, 0, today); err == nil && len(drafts) > 0 {
			parsedDrafts := voiceExpenseDrafts(drafts)
			if strings.TrimSpace(msg.Caption) != "" {
				parsedDrafts = reconcileVoiceCaption(parsedDrafts, msg.Caption, today, s.clock())
			}
			s.showVoiceExpenseDraft(ctx, chatID, msg.ID, parsedDrafts...)
			return
		} else if err != nil {
			slog.Warn("parse voice expenses with ai", "error", err)
		}
	}
	partial := (parsed.Amount > 0) != parsed.Category.Valid()
	if partial && !parsed.IsWorkOrder && len(parsed.Works) == 0 && len(parsed.Parts) == 0 {
		input := ParsedExpense{
			Amount: parsed.Amount, Category: parsed.Category,
			LitersML: parsed.LitersML, OdometerKm: parsed.OdometerKm,
		}
		if parsed.Amount > 0 {
			input.Comment = domain.BuildIntakeComment(parsed)
			if amount, err := domain.ParseRublesToKopecks(input.Comment); err == nil && amount == parsed.Amount {
				input.Comment = ""
			}
		}
		if parsed.Date != today {
			input.Date = parsed.Date
		}
		if s.state.PendingFilePath == nil {
			input.Source = domain.Voice
		}
		s.applyExpenseInput(ctx, input, msg.ID)
		return
	}
	if !intake.Confident(parsed) {
		s.sendExamples(ctx, "Не расслышал сумму, работу или пробег. Повторите или напишите текстом.")
		return
	}
	if !parsed.IsWorkOrder && len(parsed.Works) == 0 && len(parsed.Parts) == 0 && len(parsed.MatchedMaintenanceIDs) == 0 &&
		parsed.Amount > 0 && parsed.Category.Valid() {
		s.showVoiceExpenseDraft(ctx, chatID, msg.ID, ParsedExpense{
			Category: parsed.Category, Amount: parsed.Amount, LitersML: parsed.LitersML,
			OdometerKm: parsed.OdometerKm, Date: parsed.Date, Comment: parsed.Comment, Source: domain.Voice,
		})
		return
	}
	s.saveIntake(ctx, chatID, msg.ID, parsed, nil)
}

func appendLocalCaption(text, caption string) string {
	text, caption = strings.TrimSpace(text), strings.TrimSpace(caption)
	if caption == "" {
		return text
	}
	return strings.TrimSpace(text + "\n" + caption)
}

func voiceExpenseDrafts(items []domain.BatchExpenseDraft) []ParsedExpense {
	drafts := make([]ParsedExpense, 0, len(items))
	for _, item := range items {
		drafts = append(drafts, ParsedExpense{
			Category: item.Category, Amount: item.AmountKopecks, LitersML: item.LitersML,
			OdometerKm: item.OdometerKm, FullTank: item.FullTank, Date: item.Date,
			Place: item.Place, Comment: item.Comment, Source: domain.Voice,
		})
	}
	return drafts
}

// reconcileVoiceCaption fills fields the AI transcript missed from the local
// caption parser. The caption itself must never reach external AI requests.
func reconcileVoiceCaption(drafts []ParsedExpense, caption, today string, now time.Time) []ParsedExpense {
	local := intake.ParseLocal(caption, domain.Voice, now)
	for i := range drafts {
		draft := &drafts[i]
		if (draft.OdometerKm == nil || *draft.OdometerKm == 0) && local.OdometerKm != nil {
			km := *local.OdometerKm
			draft.OdometerKm = &km
		}
		if (draft.LitersML == nil || *draft.LitersML == 0) && local.LitersML != nil {
			ml := *local.LitersML
			draft.LitersML = &ml
		}
		if local.Date != "" && local.Date != today {
			draft.Date = local.Date
		}
		if localComment := strings.TrimSpace(local.Comment); localComment != "" && !strings.Contains(draft.Comment, localComment) {
			if draft.Comment == "" {
				draft.Comment = localComment
			} else {
				draft.Comment += " · " + localComment
			}
		}
	}
	return drafts
}

func (s *chatSession) showVoiceExpenseDraft(ctx context.Context, chatID int64, messageID int, drafts ...ParsedExpense) bool {
	if len(drafts) == 0 || !s.allowRubleInput(ctx) {
		return false
	}
	state := s.state.WithoutDraft()
	if previous := s.state.PendingFilePath; previous != nil {
		s.removeFile(*previous)
	}
	draft := drafts[0]
	draft.Source = domain.Voice
	draft.PromptMessageID = 0
	if len(drafts) > 1 {
		draft.Queued = append([]ParsedExpense(nil), drafts[1:]...)
	}
	return s.publishExpensePreview(ctx, state, draft, "", messageID)
}
