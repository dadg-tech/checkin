package partnerbot

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"strings"
	"unicode/utf16"

	"checkin/server/internal/domain"
	"checkin/server/internal/pilot"
	"github.com/go-telegram/bot"
	"github.com/go-telegram/bot/models"
)

type Repository interface {
	SetPartnerAvailability(context.Context, pilot.Partner, int, bool) (bool, error)
	PartnerRequests(context.Context, pilot.Partner) ([]pilot.Request, error)
	PartnerOffer(context.Context, pilot.Partner, int64, pilot.Offer, int64) error
	PartnerDecline(context.Context, pilot.Partner, int64, int64) error
	PartnerRevise(context.Context, pilot.Partner, int64, pilot.Revision, int64) error
	PartnerReport(context.Context, pilot.Partner, int64, pilot.Report, int64) error
}

type Bot struct {
	client   *bot.Bot
	partners map[int64]pilot.Partner
	repo     Repository
}

func New(token string, partners []pilot.Partner, repo Repository) (*Bot, error) {
	b := &Bot{repo: repo, partners: make(map[int64]pilot.Partner)}
	for _, p := range partners {
		if _, exists := b.partners[p.TelegramID]; exists || p.TelegramID <= 0 {
			return nil, errors.New("partner Telegram IDs must be positive and unique")
		}
		b.partners[p.TelegramID] = p
	}
	client, err := bot.New(token, bot.WithSkipGetMe(),
		bot.WithAllowedUpdates(bot.AllowedUpdates{models.AllowedUpdateMessage}),
		bot.WithErrorsHandler(func(error) { slog.Warn("partner bot polling failed") }),
		bot.WithDefaultHandler(func(ctx context.Context, _ *bot.Bot, u *models.Update) {
			b.handle(ctx, u, b.reply)
		}),
	)
	if err != nil {
		return nil, errors.New("cannot configure partner bot")
	}
	b.client = client
	return b, nil
}

func (b *Bot) Start(ctx context.Context) { b.client.Start(ctx) }

func (b *Bot) Send(ctx context.Context, chatID int64, text string) error {
	return b.reply(ctx, chatID, text, "")
}

func (b *Bot) reply(ctx context.Context, chatID int64, text, template string) error {
	if _, ok := b.partners[chatID]; !ok {
		return errors.New("unknown partner")
	}
	params := &bot.SendMessageParams{ChatID: chatID, Text: text, LinkPreviewOptions: &models.LinkPreviewOptions{IsDisabled: bot.True()}}
	if template != "" {
		params.ReplyMarkup = &models.InlineKeyboardMarkup{InlineKeyboard: [][]models.InlineKeyboardButton{{
			{Text: "Скопировать шаблон", CopyText: &models.CopyTextButton{Text: template}},
		}}}
	}
	if _, err := b.client.SendMessage(ctx, params); err != nil {
		return errors.New("partner message delivery failed")
	}
	return nil
}

// A card with twelve positions, a note and two versions of the work scope can
// exceed Telegram's limit. Prefer whole lines and keep the template at the end.
func splitMessage(text string) (string, string) {
	size, lastLine := 0, 0
	for i, r := range text {
		size += utf16.RuneLen(r)
		if size > 4096 {
			if lastLine > 0 {
				i = lastLine
			}
			return text[:i], text[i:]
		}
		if r == '\n' {
			lastLine = i + 1
		}
	}
	return text, ""
}

func (b *Bot) handle(ctx context.Context, u *models.Update, send func(context.Context, int64, string, string) error) {
	m := u.Message
	if m == nil || m.From == nil || m.From.IsBot || m.Chat.Type != models.ChatTypePrivate || m.Chat.ID != m.From.ID || m.ForwardOrigin != nil || m.ViaBot != nil {
		return
	}
	p, ok := b.partners[m.From.ID]
	if !ok {
		return
	}

	reply := func(text, template string) bool {
		for text != "" {
			part, rest := splitMessage(text)
			button := ""
			if rest == "" {
				button = template
			}
			if err := send(ctx, p.TelegramID, part, button); err != nil {
				slog.Warn("partner bot reply failed")
				return false
			}
			text = rest
		}
		return true
	}

	fields := strings.Fields(m.Text)
	if len(fields) == 0 {
		return
	}
	cmd := fields[0]
	if (cmd == "/ready" || cmd == "/pause") && len(fields) == 1 {
		active, err := b.repo.SetPartnerAvailability(ctx, p, m.ID, cmd == "/ready")
		if err != nil {
			reply("Не удалось изменить приём заявок. Повторите команду.", "")
			return
		}
		if active {
			reply(p.Name+" · Приём новых заявок открыт. Приостановить /pause. Текущие заявки /requests", "")
		} else {
			reply(p.Name+" · Новые заявки отключены. Обслужите текущие заявки в /requests. Возобновить приём /ready", "")
		}
		return
	}
	if cmd == "/start" || cmd == "/help" {
		reply(p.Name+" · Казань\n"+p.Address+"\nПроверьте название и адрес. Чтобы принимать новые заявки, отправьте /ready. Для паузы — /pause.\n/requests показывает заявки и записи. Время местное. Укажите суммы в рублях без пробелов.\n\n"+help(p.Kind), "")
		return
	}
	if strings.HasPrefix(cmd, "/requests") {
		page := 1
		if cmd != "/requests" {
			page, _ = strconv.Atoi(strings.TrimPrefix(cmd, "/requests_"))
		}
		requests, err := b.repo.PartnerRequests(ctx, p)
		if err != nil {
			reply(failure(err), "")
			return
		}
		const size = 4
		if page < 1 || page > (len(requests)+size-1)/size {
			reply("На этой странице нет заявок. Обновить список /requests", "")
			return
		}
		end := min(page*size, len(requests))
		for _, r := range requests[(page-1)*size : end] {
			text, template := card(p, r)
			if !reply(text, template) {
				return
			}
		}
		if end < len(requests) {
			reply(fmt.Sprintf("Следующие заявки /requests_%d", page+1), "")
		}
		return
	}
	if len(fields) < 2 {
		reply(help(p.Kind), "")
		return
	}
	id, err := strconv.ParseInt(fields[1], 10, 64)
	if err != nil || id <= 0 {
		reply("Укажите номер заявки из /requests.", "")
		return
	}
	if cmd == "/decline" && len(fields) == 2 {
		if err := b.repo.PartnerDecline(ctx, p, id, u.ID); err != nil {
			reply(failure(err), "")
			return
		}
		reply(fmt.Sprintf("Отказ по заявке №%d принят.", id), "")
		return
	}
	if cmd == "/revise" && p.Kind == "service" && len(fields) >= 4 {
		amount, ok := rubles(fields[2])
		if !ok {
			reply(reviseHelp, "")
			return
		}
		change := pilot.Revision{Amount: amount, Details: strings.Join(fields[3:], " ")}
		if err := b.repo.PartnerRevise(ctx, p, id, change, u.ID); err != nil {
			reply(failure(err), "")
			return
		}
		reply(fmt.Sprintf("Изменения по заявке №%d отправлены. До начала работ дождитесь согласия владельца в /requests.", id), "")
		return
	}
	if cmd == "/report" && p.Kind != "shop" {
		report, ok := parseReport(fields)
		if !ok {
			reply(reportHelp, "")
			return
		}
		if err := b.repo.PartnerReport(ctx, p, id, report, u.ID); err != nil {
			reply(failure(err), "")
			return
		}
		reply(fmt.Sprintf("Наряд по заявке №%d отправлен владельцу на подтверждение.", id), "")
		return
	}
	o, ok := parseOffer(p, m.Text, fields)
	if !ok {
		reply(help(p.Kind), "")
		return
	}
	if err := b.repo.PartnerOffer(ctx, p, id, o, u.ID); err != nil {
		reply(failure(err), "")
		return
	}
	reply(fmt.Sprintf("Предложение по заявке №%d отправлено. Проверить запись /requests", id), "")
}

func failure(err error) string {
	var field *domain.ValidationError
	if errors.As(err, &field) {
		return field.Message
	}
	if errors.Is(err, pilot.ErrConflict) {
		return "Заявка изменилась. Проверьте её в /requests."
	}
	return "Команда не выполнена. Проверьте доступные заявки в /requests."
}
