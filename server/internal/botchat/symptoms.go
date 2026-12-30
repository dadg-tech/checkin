package botchat

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf16"
	"unicode/utf8"

	"checkin/server/internal/domain"
	"checkin/server/internal/photopreview"
	"checkin/server/internal/store"
	"checkin/server/internal/uploads"
	"github.com/go-telegram/bot/models"
)

// Keep the Telegram reference until we have a note. Cancelling or switching cars
// can then discard this draft without leaving an unreferenced upload.
type symptomDraft struct {
	FileID     string
	VideoNote  bool
	Date       string
	OdometerKm *int64
}

func isSymptomCommand(command string) bool {
	return command == "/"+commandSymptom || command == "симптом" || command == "симптом:"
}

func (s *chatSession) handleSymptomMedia(ctx context.Context, msg *models.Message) bool {
	if msg.Text != "" {
		return false
	}
	note := strings.TrimSpace(msg.Caption)
	command, args := splitCommand(note)
	audio := msg.Voice != nil || msg.Audio != nil
	photo := len(msg.Photo) > 0
	if s.state.Mode != domain.ChatModeSymptom && msg.VideoNote == nil &&
		!(audio && isSymptomCommand(command)) && !(photo && isSymptomCommand(command)) {
		return false
	}
	if !s.requireCar(ctx, msg.ID) {
		return true
	}
	if !audio && msg.VideoNote == nil && !photo {
		s.promptSymptom(ctx)
		return true
	}
	if isSymptomCommand(command) {
		note = args
	}
	s.recordSymptom(ctx, msg, note)
	return true
}

func (s *chatSession) promptSymptom(ctx context.Context) {
	var draft symptomDraft
	_ = json.Unmarshal([]byte(s.state.DraftJSON), &draft)
	hint := "Пришлите фото, голосовое, аудио или кружок до 10 МБ. Можно просто написать заметку."
	if draft.FileID != "" {
		hint = "Теперь напишите, когда слышен звук. Например, «Звон на холодную при 2–3 тыс. оборотов»."
	}
	s.reply(ctx, s.state.ChatID, OutgoingMessage{
		HTML: true,
		Text: "📄 <b>Дневник симптомов</b>\n<i>" + escapeHTML(s.active.Name) + "</i>\n" +
			quoteBlock(hint) + "\n<i>/cancel · закрыть черновик</i>",
	})
}

func (s *chatSession) recordSymptom(ctx context.Context, msg *models.Message, note string) {
	chatID := s.state.ChatID
	if s.state.Mode != domain.ChatModeIdle && s.state.Mode != domain.ChatModeSymptom {
		s.reply(ctx, chatID, OutgoingMessage{Text: "Сначала сохраните расход или закройте черновик через /cancel. Затем отправьте /symptom."})
		return
	}
	var draft symptomDraft
	if s.state.Mode == domain.ChatModeSymptom && json.Unmarshal([]byte(s.state.DraftJSON), &draft) != nil {
		s.reply(ctx, chatID, OutgoingMessage{Text: "Не удалось прочитать черновик. Закройте его через /cancel и начните заново."})
		return
	}

	var fileID string
	var size int64
	switch {
	case msg.VideoNote != nil:
		fileID, size = msg.VideoNote.FileID, int64(msg.VideoNote.FileSize)
	case msg.Voice != nil:
		fileID, size = msg.Voice.FileID, msg.Voice.FileSize
	case msg.Audio != nil:
		fileID, size = msg.Audio.FileID, msg.Audio.FileSize
	case len(msg.Photo) > 0:
		best := msg.Photo[len(msg.Photo)-1]
		fileID, size = best.FileID, int64(best.FileSize)
	}
	if size > domain.MaxAttachmentBytes {
		s.reply(ctx, chatID, OutgoingMessage{Text: "Пришлите файл размером до 10 МБ."})
		return
	}
	if fileID != "" {
		draft = symptomDraft{FileID: fileID, VideoNote: msg.VideoNote != nil}
	}
	if draft.Date == "" && (fileID != "" || note != "") {
		now := s.clock()
		if msg.Date > 0 {
			now = time.Unix(int64(msg.Date), 0).In(now.Location())
		}
		draft.Date = now.Format(time.DateOnly)
		car, err := s.parking.Car(ctx)
		if err != nil {
			s.symptomError(ctx, err)
			return
		}
		if car.OdometerKm > 0 {
			draft.OdometerKm = &car.OdometerKm
		}
	}
	tooLong := utf8.RuneCountInString(note) > domain.MaxSymptomNote
	if note == "" || tooLong {
		raw, _ := json.Marshal(draft)
		s.state.Mode, s.state.DraftJSON = domain.ChatModeSymptom, string(raw)
		if err := s.intake.SaveTelegramDraft(ctx, s.state, msg.ID); err != nil {
			s.symptomError(ctx, err)
			return
		}
		if tooLong {
			s.reply(ctx, chatID, OutgoingMessage{HTML: true, Text: "📄 <b>Дневник симптомов</b>\n" + quoteBlock(fmt.Sprintf("Сократите заметку до %d символов и отправьте ещё раз. Для отмены нажмите /cancel.", domain.MaxSymptomNote))})
		} else {
			s.promptSymptom(ctx)
		}
		return
	}

	entry := domain.Symptom{Date: draft.Date, OdometerKm: draft.OdometerKm, Note: note}
	var storedSize int64
	if draft.FileID != "" {
		var ok bool
		storedSize, ok = s.downloadSymptom(ctx, draft, &entry)
		if !ok {
			return
		}
	}
	saved, err := s.intake.SaveTelegramSymptom(ctx, s.state, msg.ID, entry, storedSize)
	if err != nil {
		if entry.FilePath != "" {
			s.removeFile(entry.FilePath)
		}
		s.symptomError(ctx, err)
		return
	}
	s.reply(ctx, chatID, OutgoingMessage{
		HTML: true,
		Text: "✅ <b>Симптом записан</b>\n<i>" + escapeHTML(s.active.Name) + "</i>\n" +
			quoteBlock(symptomLine(saved)) + s.symptomRecurrence(ctx, saved) + "\n<i>/sto · сводка для мастера</i>",
		Buttons: s.symptomButtons(),
	})
}

func (s *chatSession) symptomRecurrence(ctx context.Context, entry domain.Symptom) string {
	serviceMap, err := s.service.ServiceMap(ctx)
	if err != nil {
		slog.Warn("load symptom recurrence history", "error", err)
		return ""
	}
	zones := make(map[int64][]domain.ServiceZone)
	for _, assignment := range serviceMap.Assignments {
		if assignment.Target == "log" {
			zones[assignment.ID] = assignment.Zones
		}
	}
	logs := make([]domain.RecurrenceLog, 0, len(serviceMap.Logs))
	for _, work := range serviceMap.Logs {
		log := work.ServiceLog
		if log.ExpenseID == nil && work.Receipt != nil {
			log.ExpenseID = &work.Receipt.ExpenseID
		}
		logs = append(logs, domain.RecurrenceLog{ServiceLog: log, Zones: zones[log.ID]})
	}
	issues, err := s.service.Issues(ctx, string(domain.IssueResolved))
	if err != nil {
		slog.Warn("load resolved issues for symptom recurrence", "error", err)
	}
	today := s.clock().Format(time.DateOnly)
	input := domain.RecurrenceInput{Subject: entry.Note, Date: entry.Date, OdometerKm: entry.OdometerKm, Today: today}
	if len(domain.FindRecurrences(input, logs, issues, nil)) == 0 {
		return ""
	}
	warranties, err := s.service.Warranties(ctx, today)
	if err != nil {
		slog.Warn("load warranties for symptom recurrence", "error", err)
	}
	matches := domain.FindRecurrences(input, logs, issues, warranties)
	lines := make([]string, 0, len(matches))
	for _, match := range matches {
		line := escapeHTML(match.Title) + " · " + dateLabel(match.DoneDate)
		if match.AmountKopecks != nil {
			line += " · " + s.formatAmount(*match.AmountKopecks)
		}
		if warranty := match.ActiveWarranty; warranty != nil {
			line += "\nГарантия для проверки — " + escapeHTML(warranty.Title) + " · до " + dateLabel(warranty.EndDate)
			if warranty.EndKm != nil {
				line += " или " + odometerLabel(*warranty.EndKm)
			}
		}
		lines = append(lines, line)
	}
	return "\n\n<b>Возможная повторная поломка</b>\n" + quoteBlock(lines...)
}

func (s *chatSession) symptomError(ctx context.Context, err error) {
	if s.replyFuelOnly(ctx, err) {
		return
	}
	if s.replyMediaQuota(ctx, err) {
		return
	}
	if !errors.Is(err, store.ErrTelegramMessageProcessed) {
		slog.Error("save telegram symptom", "error", err)
		s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: "Не удалось сохранить симптом. Попробуйте ещё раз."})
	}
}

func (s *chatSession) downloadSymptom(ctx context.Context, draft symptomDraft, entry *domain.Symptom) (int64, bool) {
	data, _, err := s.messenger.DownloadFile(ctx, draft.FileID, domain.MaxAttachmentBytes)
	if errors.Is(err, errTelegramFileTooLarge) || len(data) > domain.MaxAttachmentBytes {
		s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: "Пришлите файл размером до 10 МБ."})
		return 0, false
	}
	if err != nil {
		s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: "Не удалось загрузить запись из Telegram. Отправьте её ещё раз."})
		return 0, false
	}
	contentType, ext := domain.SymptomMediaType(data, draft.VideoNote)
	if contentType == "" {
		s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: "Не удалось прочитать файл. Отправьте фото, голосовое или кружок. Для отмены нажмите /cancel."})
		return 0, false
	}
	if strings.HasPrefix(contentType, "image/") {
		data, contentType, err = photopreview.StripMetadata(ctx, data, contentType)
		if err != nil {
			s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: "Не удалось обработать изображение. Попробуйте отправить другое фото."})
			return 0, false
		}
		ext = uploads.ExtensionForContentType(contentType)
	}
	entry.FilePath = filepath.ToSlash(filepath.Join(s.uploadNamespace(), "symptoms", rand.Text()+ext))
	entry.ContentType = contentType
	size, err := s.files.Put(entry.FilePath, bytes.NewReader(data), domain.MaxAttachmentBytes)
	if err != nil {
		s.symptomError(ctx, err)
		return 0, false
	}
	return size, true
}

func (s *chatSession) symptomButtons() [][]InlineButton {
	if link := s.appLink("symptoms", ""); link != "" {
		return [][]InlineButton{{appButton("Открыть дневник в гараже", link, "primary")}}
	}
	return nil
}

func symptomLine(entry domain.Symptom) string {
	details := []string{dateLabel(entry.Date)}
	if entry.OdometerKm != nil {
		details = append(details, odometerLabel(*entry.OdometerKm))
	} else {
		details = append(details, "пробег не указан")
	}
	if strings.HasPrefix(entry.ContentType, "video/") {
		details = append(details, "видео")
	} else if strings.HasPrefix(entry.ContentType, "image/") {
		details = append(details, "фото")
	} else if entry.ContentType != "" {
		details = append(details, "аудио")
	}
	return strings.Join(details, " · ") + "\n" + escapeHTML(entry.Note)
}

func telegramTextLength(text string) int {
	length := 0
	for _, r := range text {
		length += utf16.RuneLen(r)
	}
	return length
}

func telegramVisibleLength(htmlText string) int {
	return telegramTextLength(plainVisibleText(htmlText))
}

func (s *chatSession) sendSymptomSummary(ctx context.Context) {
	entries, err := s.service.Symptoms(ctx)
	if err != nil {
		slog.Error("list telegram symptoms", "error", err)
		s.reply(ctx, s.state.ChatID, OutgoingMessage{HTML: true, Text: "📄 <b>Дневник симптомов</b>\n<i>Не удалось открыть дневник. Попробуйте ещё раз.</i>"})
		return
	}
	heading := "📄 <b>Симптомы для СТО</b>\n<i>" + escapeHTML(s.active.Name) + "</i>"
	if len(entries) == 0 {
		s.reply(ctx, s.state.ChatID, OutgoingMessage{HTML: true, Text: heading + "\n" + quoteBlock("У этой машины пока нет записей для СТО. Добавьте первую через /symptom.")})
		return
	}

	var parts []string
	withMedia, truncated := false, false
	for _, entry := range entries {
		next := append(append([]string(nil), parts...), symptomLine(entry))
		parts = next
		withMedia = withMedia || entry.FilePath != ""
		candidate := heading + "\n" + quoteBlock(strings.Join(parts, "\n\n"))
		if telegramVisibleLength(candidate) > 4096 {
			truncated = true
			break
		}
	}
	msg := OutgoingMessage{
		HTML:    true,
		Text:    heading + "\n" + quoteBlock(strings.Join(parts, "\n\n")),
		Buttons: s.symptomButtons(),
	}
	if !truncated && !withMedia && telegramVisibleLength(msg.Text) <= 4096 {
		s.reply(ctx, s.state.ChatID, msg)
		return
	}

	const hint = "\n\n<i>Сохраните файл и откройте его в браузере.</i>"
	if telegramVisibleLength(msg.Text+hint) > 1024 {
		msg.Text = heading + fmt.Sprintf("\n<i>Всего записей — %d</i>", len(entries))
	}
	msg.Text += hint
	if err := s.uploadReport(ctx, entries, msg); err != nil {
		msg.Text = heading + "\n<i>Не удалось отправить файл. Скачайте сводку в дневнике симптомов.</i>"
		if errors.Is(err, errTelegramFileTooLarge) {
			msg.Text = heading + "\n<i>Файл слишком большой для отправки в чат. Скачайте сводку в дневнике симптомов.</i>"
		} else {
			slog.Error("send symptom report", "error", err)
		}
		s.reply(ctx, s.state.ChatID, msg)
	}
}
