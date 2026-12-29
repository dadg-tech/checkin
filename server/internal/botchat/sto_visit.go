package botchat

import (
	"context"
	"errors"
	"log/slog"
	"net/url"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

const stoVisitDays = 1

// sendStoVisitLink issues the active /sto/#token page for the selected car.
// The token is a URL fragment so it is not sent to the server as a path, and
// it is never written to logs. The share row keeps only a digest, so a later
// tap replaces the previous fragment instead of resending one we cannot read.
func (s *chatSession) sendStoVisitLink(ctx context.Context) {
	chatID := s.state.ChatID
	if s.active.AccessRole == domain.RoleEditor {
		s.reply(ctx, chatID, OutgoingMessage{HTML: true, Text: "🛠 <b>Приёмка в СТО</b>\n<i>Ссылку для мастера может отправить только владелец машины.</i>"})
		return
	}
	if !s.carWritable(ctx) {
		s.reply(ctx, chatID, OutgoingMessage{Text: s.readOnlyNotice()})
		return
	}
	if s.stoVisitURL("check") == "" {
		s.reply(ctx, chatID, OutgoingMessage{HTML: true, Text: "🛠 <b>Приёмка в СТО</b>\n<i>Адрес гаража не задан, поэтому ссылку показать не могу.</i>"})
		return
	}
	input, err := s.stoVisitInput(ctx)
	if err != nil {
		slog.Error("list records for workshop link", "error", err)
		s.reply(ctx, chatID, OutgoingMessage{HTML: true, Text: "🛠 <b>Приёмка в СТО</b>\n<i>Не удалось собрать записи. Попробуйте ещё раз.</i>"})
		return
	}
	if len(input.SymptomIDs)+len(input.RepairIDs)+len(input.RetrofitIDs)+len(input.PartIDs) == 0 {
		s.reply(ctx, chatID, OutgoingMessage{HTML: true, Text: "🛠 <b>Приёмка в СТО</b>\n" + quoteBlock("Пока нечего показать мастеру. Добавьте симптом через /symptom — и я соберу ссылку.")})
		return
	}
	link, err := s.service.CreateStoLink(ctx, input)
	if err != nil {
		var validation *domain.ValidationError
		if errors.As(err, &validation) {
			s.reply(ctx, chatID, OutgoingMessage{HTML: true, Text: "🛠 <b>Приёмка в СТО</b>\n<i>" + escapeHTML(validation.Message) + "</i>"})
			return
		}
		if errors.Is(err, store.ErrCarForbidden) {
			s.reply(ctx, chatID, OutgoingMessage{HTML: true, Text: "🛠 <b>Приёмка в СТО</b>\n<i>Ссылку для мастера может отправить только владелец машины.</i>"})
			return
		}
		slog.Error("create workshop link", "error", err)
		s.reply(ctx, chatID, OutgoingMessage{HTML: true, Text: "🛠 <b>Приёмка в СТО</b>\n<i>Не удалось создать ссылку. Попробуйте ещё раз.</i>"})
		return
	}
	page := s.stoVisitURL(link.Token)
	if page == "" {
		slog.Error("workshop link missing public url")
		s.reply(ctx, chatID, OutgoingMessage{HTML: true, Text: "🛠 <b>Приёмка в СТО</b>\n<i>Не удалось показать ссылку. Попробуйте ещё раз.</i>"})
		return
	}
	until := link.ExpiresAt
	if expires, err := time.Parse(time.RFC3339, link.ExpiresAt); err == nil {
		until = domain.FormatDateRU(expires.Format(time.DateOnly))
	}
	s.reply(ctx, chatID, OutgoingMessage{
		HTML: true,
		Text: "🛠 <b>На приёмку в СТО</b>\n" + quoteBlock(
			escapeHTML(s.active.Name),
			"Покажите кнопку мастеру. На странице только выбранные записи, без цен.",
			"Действует до "+until+". Новое нажатие заменяет предыдущую ссылку.",
		),
		Buttons: [][]InlineButton{{{Text: "Показать приёмщику", URL: page}}},
	})
}

func (s *chatSession) stoVisitURL(token string) string {
	if s.publicURL == nil || token == "" {
		return ""
	}
	return (&url.URL{Scheme: s.publicURL.Scheme, Host: s.publicURL.Host, Path: "/sto/", Fragment: token}).String()
}

func (s *chatSession) stoVisitInput(ctx context.Context) (store.StoLinkInput, error) {
	input := store.StoLinkInput{ExpiresInDays: stoVisitDays, PartIDs: []string{}}
	symptoms, err := s.service.Symptoms(ctx)
	if err != nil {
		return input, err
	}
	for _, entry := range symptoms {
		if len(input.SymptomIDs) == 100 {
			break
		}
		input.SymptomIDs = append(input.SymptomIDs, entry.ID)
	}
	logs, err := s.service.ServiceLogs(ctx)
	if err != nil {
		return input, err
	}
	for _, item := range logs {
		if item.Kind != domain.LogService && item.Kind != domain.LogRepair {
			continue
		}
		if len(input.RepairIDs) == 100 {
			break
		}
		input.RepairIDs = append(input.RepairIDs, item.ID)
	}
	projects, err := s.service.RetrofitProjects(ctx)
	if err != nil {
		return input, err
	}
	for _, project := range projects {
		if len(input.RetrofitIDs) == 100 {
			break
		}
		input.RetrofitIDs = append(input.RetrofitIDs, project.ID)
	}
	return input, nil
}
