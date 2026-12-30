package botchat

import (
	"context"
	"log/slog"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/go-telegram/bot/models"
)

const (
	commandStart         = "start"
	commandCars          = "cars"
	commandAdd           = "add"
	commandCar           = "car"
	commandTemplates     = "templates"
	commandHelp          = "help"
	commandCancel        = "cancel"
	commandUndo          = "undo"
	commandInvite        = "invite"
	commandSymptom       = "symptom"
	commandSTO           = "sto"
	commandPriemka       = "priemka"
	commandNotifications = "notifications"
	commandMute          = "mute"
	commandUnmute        = "unmute"
)

var carsCommand = models.BotCommand{Command: commandCars, Description: "Выбрать машину"}

func (s *chatSession) canInvite() bool {
	quota := s.user.Access.InviteQuota()
	return s.invites.Available() && (s.access == nil || quota == nil || *quota > 0)
}

func (s *chatSession) commands() []models.BotCommand {
	commands := []models.BotCommand{{Command: commandStart, Description: "Сводка по машине"}}
	if !s.readOnly || s.user.Access.AllowsWrite() {
		commands = append(commands, models.BotCommand{Command: commandAdd, Description: "Записать расход"})
	}
	commands = append(commands, models.BotCommand{Command: commandNotifications, Description: "Уведомления"})
	if s.active.AccessRole == domain.RoleOwner && !s.readOnly {
		commands = append(commands, models.BotCommand{Command: commandPriemka, Description: "Ссылка на приёмку в СТО"})
	}
	commands = append(commands, models.BotCommand{Command: commandHelp, Description: "Короткая справка"})
	if len(s.cars) != 1 {
		commands = append(commands, carsCommand)
	}
	if s.canInvite() {
		commands = append(commands, models.BotCommand{Command: commandInvite, Description: "Пригласить друга в Чек-ин"})
	}
	return commands
}

func (s *chatSession) configureChat(ctx context.Context) {
	if s.state.MenuConfiguredAt != nil && strings.HasPrefix(*s.state.MenuConfiguredAt, store.TelegramMenuVersion) {
		return
	}
	configCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err := s.messenger.ConfigureChat(configCtx, s.state.ChatID, s.Service.appLink(0, "", ""), s.commands()); err != nil {
		slog.Warn("configure telegram chat menu", "error", err)
		return
	}
	if err := s.store.MarkTelegramMenuConfigured(ctx, s.state.ChatID, s.user.ID, len(s.cars) != 1); err != nil {
		slog.Warn("save telegram chat menu configuration", "error", err)
	}
}

func (s *chatSession) overviewCard(ctx context.Context, now time.Time) (OutgoingMessage, error) {
	today := now.Format(time.DateOnly)
	car, items, err := s.service.Maintenance(ctx, today)
	if err != nil {
		return OutgoingMessage{}, err
	}
	summary, err := s.finance.SummaryForPeriod(ctx, now.Format("2006-01"), domain.SummaryMonth)
	if err != nil {
		return OutgoingMessage{}, err
	}
	lines := []string{"<b>🚘 Чек-ин</b> · " + escapeHTML(car.Name)}
	metrics := []string{"За этот месяц · <b>" + s.formatTotal(summary.TotalKopecks) + "</b>"}
	if domain.StaleMileage(car, today) {
		metrics = append(metrics, "На "+dateLabel(*car.OdometerUpdatedAt)+" · <b>"+odometerLabel(car.OdometerKm)+"</b>")
	} else if car.OdometerUpdatedAt != nil {
		metrics = append(metrics, "Пробег · <b>"+odometerLabel(car.OdometerKm)+"</b>")
	} else {
		metrics = append(metrics, "Пробег пока не записан")
	}
	lines = append(lines, "", quoteBlock(metrics...))
	nearest := nextTasks(items)
	if len(nearest) == 0 {
		lines = append(lines, "", "<i>Нет дел со сроком.</i>")
	} else {
		var taskLines []string
		for _, item := range nearest[:min(2, len(nearest))] {
			taskLines = append(taskLines, "• <b>"+escapeHTML(item.Title)+"</b> · "+maintenanceDeadline(item, car, today))
		}
		lines = append(lines, "", "<b>Ближайшие дела</b>", quoteBlock(taskLines...))
	}
	msg := OutgoingMessage{HTML: true}
	if s.readOnly {
		lines = append(lines, "", "<i>"+escapeHTML(s.readOnlyNotice())+"</i>")
		if link := s.appLink("", ""); link != "" {
			msg.Buttons = append(msg.Buttons, []InlineButton{appButton("Открыть гараж", link, "primary")})
		}
	} else if s.state.Mode == domain.ChatModeIdle {
		rubleLedger := domain.LedgerCurrency(car.Currency) == "RUB"
		hint := expenseInApp
		if rubleLedger {
			hint = "Напишите <code>мойка 900</code> или пришлите фото чека."
		}
		if domain.StaleMileage(car, today) {
			hint = "Обновите пробег для расчёта ТО. Например, <code>пробег 84 720</code>."
			if s.intakeEngine.CanReadImages() {
				hint = "Обновите пробег для расчёта ТО. Пришлите фото приборки или напишите <code>пробег 84 720</code>."
			}
		}
		lines = append(lines, "", "<i>"+hint+"</i>")
		if s.active.OnboardingPending && s.active.AccessRole == domain.RoleOwner {
			if link := s.appActionLink("", "setup"); link != "" {
				msg.Buttons = append(msg.Buttons, []InlineButton{appButton("Настроить машину", link, "primary")})
			}
		}
		if rubleLedger {
			actions := []InlineButton{{Text: "Добавить расход", Style: "primary", CallbackData: "entry:add"}}
			if templates, err := s.finance.Templates(ctx); err == nil && len(templates) > 0 {
				actions = append(actions, InlineButton{Text: "Шаблоны", CallbackData: "tpl:list"})
			}
			msg.Buttons = append(msg.Buttons, actions)
		} else if link := s.appLink("expenses", ""); link != "" {
			msg.Buttons = append(msg.Buttons, []InlineButton{appButton("Открыть расходы", link, "primary")})
		}
		if s.active.AccessRole == domain.RoleOwner {
			msg.Buttons = append(msg.Buttons, []InlineButton{{Text: "На приёмку в СТО", CallbackData: "sto:visit"}})
		}
	}
	msg.Text = strings.Join(lines, "\n")
	msg.Buttons = append(msg.Buttons, []InlineButton{thisMonth.button("Расходы"), upcoming.button("Ближайшие дела")})
	nav := []InlineButton{{Text: "Уведомления", CallbackData: "notif:menu"}}
	if len(s.cars) > 1 {
		nav = append(nav, InlineButton{Text: "Выбрать машину", CallbackData: "car:list"})
	}
	msg.Buttons = append(msg.Buttons, nav)
	return msg, nil
}

func (msg OutgoingMessage) withSupport(supportURL string) OutgoingMessage {
	if supportURL == "" {
		return msg
	}
	msg.Buttons = append(msg.Buttons, []InlineButton{{
		Text: "Написать в поддержку",
		URL:  supportURL,
	}})
	return msg
}

func resumeButton() InlineButton {
	return InlineButton{Text: "К черновику", Style: "primary", CallbackData: "entry:resume"}
}

func (s *chatSession) sendExamples(ctx context.Context, reason string) {
	msg := OutgoingMessage{HTML: true}
	if domain.LedgerCurrency(s.active.Currency) != "RUB" {
		msg.Text = "📄 <b>Чек-ин</b>\n" + quoteBlock(escapeHTML(reason), expenseInApp)
		msg.Buttons = [][]InlineButton{{thisMonth.button("Расходы")}}
	} else if s.state.Mode != domain.ChatModeIdle {
		msg.Text = "📄 <b>Черновик на месте</b>\n" + quoteBlock(escapeHTML(reason)) + "\n<i>Продолжите черновик или закройте через /cancel.</i>"
		msg.Buttons = [][]InlineButton{{resumeButton()}}
	} else {
		msg.Text = "📄 <b>Чек-ин</b>\n" + quoteBlock(escapeHTML(reason)) +
			"\n<i>Чтобы записать расход, отправьте <code>мойка 900</code>.\nЧтобы посмотреть траты, напишите <code>расходы</code>.</i>"
		msg.Buttons = [][]InlineButton{{{Text: "Добавить расход", CallbackData: "entry:add"}, thisMonth.button("Расходы")}}
	}
	s.reply(ctx, s.state.ChatID, msg)
}

func (s *chatSession) sendHelp(ctx context.Context, chatID int64) {
	if s.readOnly {
		text := "📄 <b>Чек-ин</b>\n<i>" + escapeHTML(s.readOnlyNotice()) + "</i>\n" +
			quoteBlock("<code>что по машине?</code> · <code>расходы</code> · <code>пробег</code> · <code>когда ТО?</code>") +
			"\n<i>Команды: /start · /notifications · /help</i>"
		msg := OutgoingMessage{HTML: true, Text: text}
		if s.state.Mode != domain.ChatModeIdle {
			msg.Buttons = [][]InlineButton{{resumeButton()}}
		}
		msg.Buttons = append(msg.Buttons, []InlineButton{{Text: "Уведомления", CallbackData: "notif:menu"}})
		s.reply(ctx, chatID, msg.withSupport(s.supportURL))
		return
	}
	recordLines := []string{
		"<code>мойка 900</code> · <code>пробег 84 720</code>",
		"Фото чека или PDF",
	}
	if domain.LedgerCurrency(s.active.Currency) != "RUB" {
		recordLines = []string{"<code>пробег 84 720</code>", expenseInApp}
	}
	if s.intakeEngine.CanTranscribe() {
		recordLines = append(recordLines, "Можно голосом.")
	}
	commandLines := []string{"/start · /add · /notifications · /mute", "/undo · /cancel"}
	if len(s.cars) > 1 {
		commandLines = append(commandLines, "/cars")
	}
	if s.canInvite() {
		commandLines = append(commandLines, "/invite")
	}
	if s.active.AccessRole == domain.RoleOwner && !s.readOnly {
		commandLines = append(commandLines, "/priemka · ссылка на приёмку в СТО")
	}
	lines := []string{
		"🛠 <b>Чек-ин — коротко</b>",
		"",
		"<b>Записать</b>",
		quoteBlock(recordLines...),
		"",
		"<b>Спросить или напомнить</b>",
		quoteBlock(
			"<code>что по машине?</code> · <code>расходы</code> · <code>когда ТО?</code>",
			"<code>напомни завтра проверить масло</code>",
		),
		"",
		"<b>Команды</b>",
		quoteBlock(commandLines...),
		"",
		"<i>Сметы, паспорт, гарантии и дневник СТО — в приложении «Гараж».</i>",
	}
	msg := OutgoingMessage{HTML: true, Text: strings.Join(lines, "\n")}
	if s.state.Mode != domain.ChatModeIdle {
		msg.Buttons = [][]InlineButton{{resumeButton()}}
	}
	msg.Buttons = append(msg.Buttons, []InlineButton{{Text: "Уведомления", CallbackData: "notif:menu"}})
	s.reply(ctx, chatID, msg.withSupport(s.supportURL))
}

func (s *chatSession) sendCarPassport(ctx context.Context, chatID int64) {
	passport, err := s.service.CarPassport(ctx)
	if err != nil {
		slog.Error("load car passport", "error", err)
		s.reply(ctx, chatID, OutgoingMessage{HTML: true, Text: "📄 <b>Паспорт машины</b>\n<i>Не удалось открыть паспорт машины. Попробуйте ещё раз.</i>"})
		return
	}
	empty := passport.VIN == "" && passport.Plate == "" && passport.Engine == "" &&
		passport.EngineNumber == "" && passport.Trim == "" && passport.Color == "" &&
		passport.ProductionDate == "" && passport.Country == "" &&
		passport.Ownership.PurchaseDate == "" && passport.Ownership.PurchasePriceKopecks == nil &&
		passport.Ownership.InitialOdometerKm == nil && passport.Ownership.ReceivedDate == "" &&
		len(passport.InsurancePolicies) == 0 && len(passport.Items) == 0
	if empty {
		text := "Паспорт машины пока пуст."
		if !s.readOnly {
			text += " Добавьте VIN или данные о масле и шинах в настройках гаража."
		}
		msg := OutgoingMessage{HTML: true, Text: "📄 <b>Паспорт машины</b>\n" + quoteBlock(escapeHTML(text))}
		if link := s.appLink("", ""); link != "" {
			msg.Buttons = [][]InlineButton{{appButton("Открыть гараж", link, "")}}
		}
		s.reply(ctx, chatID, msg)
		return
	}

	header := "📄 <b>Паспорт машины</b>"
	if len(s.cars) > 1 {
		header += "\n<i>" + escapeHTML(s.active.Name) + "</i>"
	}
	var lines []string
	var buttons [][]InlineButton
	appendItem := func(key, value string) {
		if value == "" {
			return
		}
		lines = append(lines, escapeHTML(key)+": <code>"+escapeHTML(value)+"</code>")
		buttons = append(buttons, []InlineButton{{Text: "Копировать: " + key, CopyText: value}})
	}
	if passport.VIN != "" {
		appendItem("VIN", passport.VIN)
	}
	appendItem("Госномер", passport.Plate)
	appendItem("Двигатель", passport.Engine)
	appendItem("Номер двигателя", passport.EngineNumber)
	appendItem("Комплектация", passport.Trim)
	appendItem("Цвет", passport.Color)
	if passport.ProductionDate != "" {
		appendItem("Дата производства", domain.FormatDateRU(passport.ProductionDate))
	}
	appendItem("Страна происхождения", passport.Country)
	if passport.Ownership.PurchaseDate != "" {
		appendItem("Дата покупки", domain.FormatDateRU(passport.Ownership.PurchaseDate))
	}
	if passport.Ownership.PurchasePriceKopecks != nil {
		appendItem("Стоимость покупки", s.formatAmount(*passport.Ownership.PurchasePriceKopecks))
	}
	if passport.Ownership.InitialOdometerKm != nil {
		appendItem("Начальный пробег", domain.FormatOdometerRU(*passport.Ownership.InitialOdometerKm))
	}
	if passport.Ownership.ReceivedDate != "" {
		appendItem("Дата получения", domain.FormatDateRU(passport.Ownership.ReceivedDate))
	}
	for _, policy := range passport.InsurancePolicies {
		value := strings.TrimSpace(policy.Company + " " + policy.PolicyNumber)
		if policy.StartDate != "" || policy.EndDate != "" {
			value += " · " + domain.FormatDateRU(policy.StartDate) + "–" + domain.FormatDateRU(policy.EndDate)
		}
		if policy.PremiumKopecks != nil {
			value += " · " + s.formatAmount(*policy.PremiumKopecks)
		}
		appendItem("Полис "+policy.Kind.LabelRU(), value)
	}
	for _, item := range passport.Items {
		appendItem(item.Key, item.Value)
	}
	text := header + "\n" + quoteBlock(lines...)
	s.reply(ctx, chatID, OutgoingMessage{Text: text, HTML: true, Buttons: buttons})
}

func dateLabel(date string) string {
	return escapeHTML(domain.FormatDateRU(date))
}

func litersLabel(ml *int64) string {
	return strings.Replace(domain.FormatLitersCSV(ml), ".", ",", 1) + " л"
}

func odometerLabel(km int64) string {
	return domain.FormatOdometerRU(km)
}

func (s *chatSession) reply(ctx context.Context, chatID int64, msg OutgoingMessage) {
	s.publish(ctx, chatID, 0, msg)
}

func (s *chatSession) publish(ctx context.Context, chatID int64, messageID int, msg OutgoingMessage) int {
	if s.parking != nil {
		key := callbackCarKey(s.active.ID) + ":"
		for _, row := range msg.Buttons {
			for i := range row {
				data := row[i].CallbackData
				if data != "" && !strings.HasPrefix(data, "car:") && !strings.HasPrefix(data, "notif:") && !strings.HasPrefix(data, "pk_") {
					row[i].CallbackData = key + data
				}
			}
		}
	}
	sendCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if messageID > 0 {
		if err := s.messenger.Edit(sendCtx, chatID, messageID, msg); err == nil {
			return messageID
		} else {
			slog.Warn("edit telegram card", "error", err)
		}
	}
	id, err := s.messenger.Send(sendCtx, chatID, msg)
	if err != nil {
		slog.Error("send telegram reply", "error", err)
	}
	return id
}
