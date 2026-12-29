package botchat

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"checkin/server/internal/ai"
	"checkin/server/internal/domain"
	"github.com/go-telegram/bot/models"
)

const (
	estimateAuditTTL      = 15 * time.Minute
	estimateAuditCapacity = 256
	clubAIRequired        = "Эта функция доступна владельцу автомобиля с подпиской."
)

type pendingEstimateAudit struct {
	scope   ai.Scope
	chatID  int64
	text    string
	expires time.Time
}

type estimateAuditCache struct {
	mu      sync.Mutex
	entries map[string]pendingEstimateAudit
}

func (s *chatSession) aiScope() ai.Scope {
	return ai.Scope{UserID: s.user.ID, CarID: s.active.ID}
}

func (s *chatSession) canUseClubAI() bool {
	return s.parking != nil && !s.readOnly && s.active.AccessRole == domain.RoleOwner &&
		s.user.Access.Tier == domain.TierClub && s.user.Access.AllowsWrite()
}

func (s *chatSession) estimateAuditButton(text string) []InlineButton {
	if !s.ai.HasAssistant() || !s.canUseClubAI() {
		return nil
	}
	cache := &s.estimateAudits
	cache.mu.Lock()
	defer cache.mu.Unlock()
	now := s.clock()
	for token, entry := range cache.entries {
		if !now.Before(entry.expires) {
			delete(cache.entries, token)
		}
	}
	if len(cache.entries) >= estimateAuditCapacity {
		return nil
	}
	if cache.entries == nil {
		cache.entries = make(map[string]pendingEstimateAudit)
	}
	token := rand.Text()
	cache.entries[token] = pendingEstimateAudit{
		scope: s.aiScope(), chatID: s.state.ChatID, text: text, expires: now.Add(estimateAuditTTL),
	}
	return []InlineButton{{Text: "Аудит через ИИ", CallbackData: "est_ai:" + token}}
}

func (s *chatSession) takeEstimateAudit(token string) string {
	cache := &s.estimateAudits
	cache.mu.Lock()
	defer cache.mu.Unlock()
	entry, ok := cache.entries[token]
	if !ok {
		return ""
	}
	if !s.clock().Before(entry.expires) {
		delete(cache.entries, token)
		return ""
	}
	if entry.chatID != s.state.ChatID || entry.scope != s.aiScope() {
		return ""
	}
	delete(cache.entries, token)
	return entry.text
}

func (s *chatSession) auditEstimate(ctx context.Context, cb *models.CallbackQuery, token string) {
	if !s.allowRubleCallback(ctx, cb.ID) {
		return
	}
	switch {
	case !s.canUseClubAI():
		_ = s.messenger.AnswerCallback(ctx, cb.ID, clubAIRequired)
		return
	case !s.ai.HasAssistant():
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "ИИ не подключён.")
		return
	}
	text := s.takeEstimateAudit(token)
	if text == "" {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Кнопка устарела. Пришлите смету ещё раз.")
		return
	}
	_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
	if ai.ContainsDocumentPII(text) {
		s.replyAIError(ctx, ai.ErrPIIRejected)
		return
	}
	now := s.clock()
	input, err := ai.LoadEstimateAuditInput(ctx, s.service, text, now.Format(time.DateOnly))
	if err != nil {
		s.replyAIError(ctx, err)
		return
	}
	result, _, err := s.ai.AuditEstimate(ctx, s.aiScope(), input)
	if err != nil {
		s.replyAIError(ctx, err)
		return
	}
	lines := []string{result.Summary}
	for _, section := range []struct {
		title string
		flags []ai.EstimateAuditFlag
	}{
		{"Повторы и гарантии", result.Duplicates},
		{"Цены и состав работ", result.PriceAndScopeFlags},
	} {
		if len(section.flags) == 0 {
			continue
		}
		lines = append(lines, "", section.title)
		for _, flag := range section.flags {
			lines = append(lines, "• "+flag.Item+" — "+flag.Reason)
		}
	}
	lines = append(lines, "", "Вопросы мастеру")
	for _, question := range result.QuestionsForMaster {
		lines = append(lines, "• "+question)
	}
	s.replyAIText(ctx, "Аудит сметы через ИИ", strings.Join(lines, "\n"))
}

func (s *chatSession) askAssistant(ctx context.Context, messageID int, question string) {
	if !s.requireCar(ctx, messageID) {
		return
	}
	question = strings.TrimSpace(question)
	switch {
	case !s.canUseClubAI():
		s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: clubAIRequired})
		return
	case !s.ai.HasAssistant():
		s.replyAIError(ctx, ai.ErrDisabled)
		return
	case question == "" || !utf8.ValidString(question) || strings.ContainsRune(question, 0) || utf8.RuneCountInString(question) > 1200:
		s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: "Напишите /ask и вопрос об автомобиле длиной до 1200 символов."})
		return
	case ai.ContainsDocumentPII(question):
		s.replyAIError(ctx, ai.ErrPIIRejected)
		return
	}
	today := s.clock().Format(time.DateOnly)
	car, items, err := s.service.Maintenance(ctx, today)
	if err != nil {
		s.replyAIError(ctx, err)
		return
	}
	tasks := nextTasks(items)
	nearest := ""
	for _, item := range tasks {
		if item.DueDate != nil && (nearest == "" || *item.DueDate < nearest) {
			nearest = *item.DueDate
		}
	}
	facts := fmt.Sprintf("Машина: %s\nХарактеристики: %s\nПробег: %d км\nЗапланировано работ: %d",
		ai.RedactPII(car.Name), ai.RedactPII(car.Spec), car.OdometerKm, len(tasks))
	if nearest != "" {
		facts += "\nБлижайший срок ТО: " + nearest
	}
	// Mark the incoming command before spending quota so Telegram retries cannot re-run it.
	if messageID > 0 {
		if err := s.store.SkipTelegramMessage(ctx, s.state.ChatID, messageID); err != nil {
			s.replyAIError(ctx, err)
			return
		}
	}
	result, err := s.ai.AskAssistant(ctx, s.aiScope(), ai.AssistantRequest{Consent: true, Question: question, Facts: facts})
	if err != nil {
		s.replyAIError(ctx, err)
		return
	}
	answer := result.Answer
	if len(result.Actions) > 0 {
		answer += "\n\nВозможные действия"
		for _, action := range result.Actions {
			answer += "\n• " + action.Label + " — " + action.Title
		}
	}
	s.replyAIText(ctx, "Ответ ИИ", answer)
}

func (s *chatSession) replyAIError(ctx context.Context, err error) {
	message := "ИИ не смог обработать запрос. Повторите позже."
	switch {
	case errors.Is(err, ai.ErrQuotaExceeded):
		message = "Месячный лимит запросов к ИИ исчерпан."
	case errors.Is(err, ai.ErrPIIRejected):
		message = "Удалите VIN, госномер, контакты и ссылки перед отправкой."
	case errors.Is(err, ai.ErrRateLimited):
		message = "Слишком много запросов. Подождите минуту."
	case errors.Is(err, ai.ErrBusy):
		message = "ИИ занят. Повторите позже."
	case errors.Is(err, ai.ErrDisabled):
		message = "ИИ не подключён."
	}
	s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: message})
}

func (s *chatSession) replyAIText(ctx context.Context, title, text string) {
	const limit = 1900 // Runs below Telegram's limit even with UTF-16 surrogate pairs.
	runes := []rune(text)
	for len(runes) > 0 {
		chunk := string(runes[:min(len(runes), limit)])
		if len(runes) > limit {
			if end := strings.LastIndexByte(chunk, '\n'); end > len(chunk)/2 {
				chunk = chunk[:end]
			}
		}
		s.reply(ctx, s.state.ChatID, OutgoingMessage{
			Text: "<b>" + escapeHTML(title) + "</b>\n\n" + escapeHTML(chunk), HTML: true, DisablePreview: true,
		})
		runes = runes[utf8.RuneCountInString(chunk):]
		for len(runes) > 0 && runes[0] == '\n' {
			runes = runes[1:]
		}
	}
}
