package botchat

import (
	"context"
	"fmt"
	"log/slog"
	"regexp"
	"strings"
	"unicode/utf8"

	"checkin/server/internal/banknotice"
	"checkin/server/internal/domain"
	"github.com/go-telegram/bot/models"
)

// The only persisted state is a prompt, never a document, its text or a new expense.
const estimatePrompt = `{"awaitingEstimate":true}`

var (
	estimateHeading = regexp.MustCompile(`(?im)^[\t \p{Zs}]*(?:/estimate(?:@[a-z\d_]+)?|(?:провер(?:ь(?:те)?|ить)\s+)?(?:предварительн(?:ая|ую)\s+)?смет[ау](?:[ \t]+сто)?|проверка сметы)(?:$|[\s\p{Zs}:.,!?№—–-]+)`)
	estimateMention = regexp.MustCompile(`(?i)(?:^|[^\p{L}])(?:смет[ауы]|smeta|estimate)(?:$|[^\p{L}])`)
)

func (s *chatSession) awaitingEstimate() bool {
	return s.state.Mode == domain.ChatModeClarifyExpense && s.state.DraftJSON == estimatePrompt
}

func (s *chatSession) promptEstimate(ctx context.Context) {
	if !s.allowRubleInput(ctx) {
		return
	}
	if s.state.Mode != domain.ChatModeIdle && !s.awaitingEstimate() {
		s.reply(ctx, s.state.ChatID, OutgoingMessage{
			HTML: true,
			Text: "📊 <b>Проверка сметы</b>\n<i>Сейчас открыт другой черновик. Для разовой проверки начните текст или подпись к файлу со слова «Смета». Черновик останется на месте.</i>",
		})
		return
	}
	state := s.state
	state.Mode, state.DraftJSON = domain.ChatModeClarifyExpense, estimatePrompt
	if err := s.car.SaveTelegramDraft(ctx, state, 0); err != nil {
		s.reply(ctx, state.ChatID, OutgoingMessage{HTML: true, Text: "📊 <b>Проверка сметы</b>\n<i>Не удалось начать проверку. Пришлите смету с подписью «Смета».</i>"})
		return
	}
	s.reply(ctx, state.ChatID, OutgoingMessage{
		HTML: true,
		Text: "📊 <b>Проверка сметы</b>\n<i>" + escapeHTML(s.active.Name) + "</i>\n" +
			quoteBlock("Пришлите фото, PDF до 10 МБ или список с ценами в рублях. Каждую позицию начните с новой строки и укажите цену в конце. Для сравнения в BMW Club добавьте перед ценой «с материалами» или «без материалов».") +
			"\n<i>Сверю с историей машины и подготовлю вопросы мастеру. Расход не запишу.</i>\n<i>/cancel · выйти из проверки</i>",
	})
}

// Route both explicitly marked estimates and the next reply to /estimate before
// any document, expense, or voice intake. Photos and PDFs share one OCR pass.
func (s *chatSession) handleEstimateMessage(ctx context.Context, msg *models.Message) bool {
	raw := strings.TrimSpace(msg.Text)
	if raw == "" {
		raw = strings.TrimSpace(msg.Caption)
	} else if !s.awaitingEstimate() && reminderPrefix.MatchString(raw) {
		return false
	}
	if msg.ForwardOrigin != nil && s.state.Mode == domain.ChatModeIdle && !strings.HasPrefix(raw, "/") {
		return false
	}
	if !estimateMention.MatchString(raw) && (msg.Document == nil || !estimateMention.MatchString(msg.Document.FileName)) {
		if !s.awaitingEstimate() {
			return false
		}
		switch chatPhrase(msg.Text) {
		case "/cancel", "отмени", "отмена", "отменить", "/help", "/start", "/cars":
			return false
		}
	}
	if command, args := splitCommand(raw); command == "/"+commandAdd && !s.awaitingEstimate() {
		raw = args
	}
	car, rest, addressed := matchCarPrefix(s.allCars, raw)
	if addressed {
		raw = rest
	}
	if !s.requireCar(ctx, msg.ID) {
		return true
	}
	if header := estimateHeading.FindStringIndex(raw); header != nil && header[0] == 0 {
		raw = strings.TrimSpace(raw[header[1]:])
	}
	if !s.consumeEstimate(ctx, msg.ID) {
		return true
	}
	switch {
	case addressed && car.ID != s.active.ID:
		s.reply(ctx, s.state.ChatID, OutgoingMessage{HTML: true, Text: "📊 <b>Проверка сметы</b>\n<i>Для проверки сметы другой машины выберите её через /cars и пришлите смету ещё раз.</i>"})
	case msg.Document != nil && statementDocument(msg.Document):
		s.sendStatementImport(ctx, msg.ID)
	case len(msg.Photo) > 0 || msg.Document != nil:
		s.handleFileMessage(ctx, s.state.ChatID, msg, true)
	case s.awaitingEstimate() && (msg.Text == "" || strings.HasPrefix(raw, "/")):
		s.reply(ctx, s.state.ChatID, OutgoingMessage{
			HTML: true,
			Text: "📊 <b>Проверка сметы</b>\n" +
				quoteBlock("Жду смету. Пришлите одно фото, PDF до 10 МБ или список с ценами текстом. Для голосовых и других команд сначала выйдите из проверки через /cancel."),
		})
	case msg.Text == "" || raw == "" || strings.HasPrefix(raw, "/"):
		s.promptEstimate(ctx)
	default:
		s.reviewEstimate(ctx, raw)
	}
	return true
}

// Even a failed download can be redelivered after /cancel, when the chat is
// back in quick-entry mode and the uncaptioned file would become an expense.
func (s *chatSession) consumeEstimate(ctx context.Context, id int) bool {
	if err := s.store.SkipTelegramMessage(ctx, s.state.ChatID, id); err != nil {
		s.reply(ctx, s.state.ChatID, OutgoingMessage{HTML: true, Text: "📊 <b>Проверка сметы</b>\n<i>Не удалось начать проверку. Повторите /estimate.</i>"})
		return false
	}
	return true
}

func (s *chatSession) reviewEstimate(ctx context.Context, text string) {
	if !s.allowRubleInput(ctx) {
		return
	}
	now := s.clock()
	text = strings.TrimSpace(text)
	result := OutgoingMessage{HTML: true, Buttons: [][]InlineButton{{{Text: "Исправить смету", CallbackData: "estimate:check"}}}}
	switch {
	case text == "" || !utf8.ValidString(text) || strings.ContainsRune(text, 0):
		result.Text = "📊 <b>Проверка сметы</b>\n<i>Не удалось прочитать смету. Пришлите строки с ценами текстом.</i>"
	case utf8.RuneCountInString(text) > 20000:
		result.Text = "📊 <b>Проверка сметы</b>\n<i>Смета длиннее 20 000 символов. Пришлите только нужные строки.</i>"
	case banknotice.Parse(text, now).Kind != banknotice.Ordinary:
		result.Text = "📊 <b>Проверка сметы</b>\n<i>Проверьте документ. Для проверки сметы нужны только работы, детали и цены без банковских данных.</i>"
	default:
		answer, err := s.car.ReviewEstimate(ctx, text, now)
		if err != nil {
			slog.Warn("review telegram estimate", "error", err)
			result.Text = "📊 <b>Проверка сметы</b>\n<i>Не удалось проверить смету. Попробуйте ещё раз.</i>"
		} else {
			result.Text = "📊 <b>Проверка сметы</b>\n" + quoteBlock(escapeHTML(answer.Text))
			result.Buttons = append(result.Buttons, estimateQuestionButtons(answer.Questions)...)
			if button := s.estimateAuditButton(text); button != nil {
				result.Buttons = append(result.Buttons, button)
				result.Text += "\n<i>Кнопка аудита отправит текст сметы и данные о машине во внешний сервис ИИ.</i>"
			}
		}
	}
	if s.awaitingEstimate() {
		idle := s.state.WithoutDraft()
		if err := s.car.SaveTelegramDraft(ctx, idle, 0); err != nil {
			s.reply(ctx, s.state.ChatID, OutgoingMessage{HTML: true, Text: "📊 <b>Проверка сметы</b>\n<i>Не удалось завершить проверку. Нажмите /cancel.</i>"})
			return
		}
		s.state = idle
	}
	result.Text += "\n\n<i>Расход не записан. Для повторной проверки отправьте исправленные строки с пометкой «Смета».</i>"
	s.reply(ctx, s.state.ChatID, result)
}

func estimateQuestionButtons(questions []string) [][]InlineButton {
	const limit = 256
	var groups []string
	var group strings.Builder
	size := 0
	for _, question := range questions {
		length := utf8.RuneCountInString(question)
		if length == 0 || length > limit {
			continue
		}
		if size > 0 && size+1+length > limit {
			groups = append(groups, group.String())
			group.Reset()
			size = 0
		}
		if size > 0 {
			group.WriteByte('\n')
			size++
		}
		group.WriteString(question)
		size += length
	}
	if size > 0 {
		groups = append(groups, group.String())
	}
	buttons := make([][]InlineButton, 0, len(groups))
	for i, group := range groups {
		label := "Скопировать вопросы мастеру"
		if len(groups) > 1 {
			label = fmt.Sprintf("%s (%d/%d)", label, i+1, len(groups))
		}
		buttons = append(buttons, []InlineButton{{Text: label, CopyText: group}})
	}
	return buttons
}
