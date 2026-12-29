package botchat

import (
	"context"
	"io/fs"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/uploads"
)

func (s *chatSession) warrantyCallback(ctx context.Context, data string) {
	if strings.HasPrefix(data, "warranty_ok:") {
		s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: "Отлично! Если до конца гарантии появятся замечания, выберите эту машину и используйте /symptom."})
		return
	}
	if id, ok := strings.CutPrefix(data, "warranty_sym:"); ok {
		s.recordWarrantySymptom(ctx, id)
		return
	}
	if id, ok := strings.CutPrefix(data, "warranty:"); ok {
		s.showWarranties(ctx, "", id)
		return
	}
	id, err := strconv.ParseInt(strings.TrimPrefix(data, "receipt:"), 10, 64)
	if err == nil && id > 0 {
		file, err := s.service.WarrantyAttachment(ctx, id)
		if err == nil {
			s.sendReceipt(ctx, file, "📄 <b>Чек по гарантии</b>\n<i>"+escapeHTML(s.active.Name)+"</i>")
			return
		}
	}
	s.reply(ctx, s.state.ChatID, OutgoingMessage{HTML: true, Text: "📄 <b>Гарантии</b>\n<i>Чек недоступен. Повторите поиск через /warranty.</i>"})
}

func (s *chatSession) recordWarrantySymptom(ctx context.Context, id string) {
	reply := func(text string) {
		s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: text})
	}
	if !s.carWritable(ctx) {
		reply(s.readOnlyNotice())
		return
	}
	today := s.clock().Format(time.DateOnly)
	items, err := s.service.Warranties(ctx, today)
	if err != nil {
		reply("Не удалось загрузить гарантию. Попробуйте позже.")
		return
	}
	for _, w := range items {
		if w.ID != id {
			continue
		}
		entry := domain.Symptom{
			Date: today,
			Note: truncateRunes("Диагностика по гарантии: "+w.Title, domain.MaxSymptomNote),
		}
		if _, _, err := s.service.CreateSymptom(ctx, entry, "warranty-sym:"+id); err != nil {
			reply("Не удалось записать симптом. Попробуйте позже.")
			return
		}
		reply("Симптом записан. Выберите эту машину в боте и используйте /symptom, чтобы записать подробности, фото или аудио.")
		return
	}
	reply("Гарантия не найдена. Проверьте список через /warranty.")
}

func (s *chatSession) showWarranties(ctx context.Context, query, id string) {
	items, err := s.service.Warranties(ctx, s.clock().Format(time.DateOnly))
	if err != nil {
		s.reply(ctx, s.state.ChatID, OutgoingMessage{HTML: true, Text: "📄 <b>Гарантии</b>\n<i>Не удалось загрузить гарантии. Повторите запрос позже.</i>"})
		return
	}
	matches := make([]domain.Warranty, 0)
	for _, w := range items {
		if (id == "" || w.ID == id) && strings.Contains(strings.ToLower(w.Title), strings.ToLower(query)) {
			matches = append(matches, w)
		}
	}
	msg := OutgoingMessage{HTML: true, Text: "📄 <b>Гарантии</b>\n<i>" + escapeHTML(s.active.Name) + "</i>"}
	switch {
	case len(matches) == 0:
		msg.Text += "\n" + quoteBlock("Ничего не найдено. Добавьте гарантию к расходу или работе в гараже.")
	case len(matches) == 1 && (query != "" || id != ""):
		w := matches[0]
		msg.Text = "📄 <b>" + escapeHTML(w.Description()) + "</b>\n<i>" + escapeHTML(s.active.Name) + "</i>"
		var files []domain.Attachment
		if w.ExpenseID != nil {
			files, err = s.telegram.AttachmentsForExpense(ctx, *w.ExpenseID)
		} else {
			files, err = s.telegram.AttachmentsForServiceLog(ctx, *w.ServiceLogID)
		}
		switch {
		case err != nil:
			msg.Text += "\n" + quoteBlock("Не удалось загрузить чеки.")
		case len(files) == 0:
			msg.Text += "\n" + quoteBlock("Чека пока нет. Прикрепите его в разделе «Гарантии» в гараже.")
		case len(files) == 1:
			s.sendReceipt(ctx, files[0], msg.Text)
			return
		default:
			msg.Text += "\n<i>Выберите файл из этой записи.</i>"
			for _, f := range files[:min(len(files), 90)] {
				msg.Buttons = append(msg.Buttons, []InlineButton{{Text: truncateRunes(f.OriginalName, 55), CallbackData: "receipt:" + strconv.FormatInt(f.ID, 10)}})
			}
		}
	default:
		var rows []string
		if len(matches) > 12 {
			msg.Text += "\n<i>Показаны 12 последних. Уточните название, например /warranty АКБ.</i>"
		}
		for _, w := range matches[:min(len(matches), 12)] {
			rows = append(rows, "• "+escapeHTML(w.Description()))
			msg.Buttons = append(msg.Buttons, []InlineButton{{Text: truncateRunes(w.Title, 35) + " · " + domain.FormatDateRU(w.StartDate), CallbackData: "warranty:" + w.ID}})
		}
		msg.Text += "\n" + quoteBlock(rows...) + "\n<i>Выберите позицию, чтобы получить чек.</i>"
	}
	s.publishAnswer(ctx, 0, msg)
}

func (s *chatSession) sendReceipt(ctx context.Context, a domain.Attachment, caption string) {
	// Older warranty receipts can also be stored directly under uploads.
	dir, _ := path.Split(a.FilePath)
	var file uploads.File
	err := fs.ErrNotExist
	if dir == "" || dir == "attachments/" || dir == filepath.ToSlash(s.uploadNamespace())+"/attachments/" {
		file, err = s.files.Open(a.FilePath)
	}
	if err == nil {
		defer file.Close()
		sendCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		err = s.messenger.SendDocument(sendCtx, s.state.ChatID, cleanFileName(a.OriginalName, a.ContentType), file, OutgoingMessage{Text: caption, HTML: true})
	}
	if err != nil {
		s.reply(ctx, s.state.ChatID, OutgoingMessage{HTML: true, Text: "📄 <b>Гарантии</b>\n<i>Не удалось отправить чек. Откройте «Гарантии» в гараже.</i>"})
	}
}
