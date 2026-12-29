package botchat

import (
	"context"
	"fmt"
	"log/slog"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/outbound"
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

func (s *chatSession) receiptPrompt(ctx context.Context, draft ParsedExpense, prefix string) OutgoingMessage {
	msg := OutgoingMessage{HTML: true}
	switch {
	case draft.Amount > 0:
		msg.Text = "📄 <b>Файл получен</b>\n" +
			quoteBlock("<b>"+domain.FormatRublesRU(draft.Amount)+"</b>") +
			"\n<i>Выберите категорию, чтобы записать расход с файлом.</i>"
		msg.Buttons = categoryButtons(prefix + "cat:")
	case draft.Category.Valid():
		msg.Text = "📄 <b>" + domain.CategoryLabelRU(draft.Category) + "</b> · Файл получен\n" +
			quoteBlock("Напишите сумму в рублях, например <code>900</code>.")
	default:
		msg.Text = "📄 <b>Файл получен</b>\n" +
			quoteBlock("Напишите сумму и категорию, например <code>бензин 3200</code>.")
	}
	if targets := s.recentAttachmentTargets(ctx, prefix); len(targets) > 0 {
		msg.Text += "\n\n<i>Уже записали? Выберите запись ниже, чтобы прикрепить к ней файл.</i>"
		msg.Buttons = append(msg.Buttons, targets...)
	}
	return msg
}

func (s *chatSession) recentAttachmentTargets(ctx context.Context, prefix string) [][]InlineButton {
	var buttons [][]InlineButton
	if expenses, err := s.finance.RecentExpenses(ctx, 3); err == nil {
		for _, expense := range expenses {
			buttons = append(buttons, []InlineButton{{
				Text:         domain.CategoryLabelRU(expense.Category) + " · " + s.formatAmount(expense.Amount) + " · " + expenseDateLabel(expense),
				CallbackData: prefix + "exp:" + strconv.FormatInt(expense.ID, 10),
			}})
		}
	}
	if logs, err := s.service.RecentServiceLogs(ctx, 2); err == nil {
		for _, work := range logs {
			buttons = append(buttons, []InlineButton{{
				Text:         truncateRunes(work.Title, 28) + " · " + dateLabel(work.DoneDate),
				CallbackData: prefix + "log:" + strconv.FormatInt(work.ID, 10),
			}})
		}
	}
	return buttons
}

func (s *chatSession) readingSaved(reading domain.Reading, car domain.Car) OutgoingMessage {
	metrics := []string{"<b>" + odometerLabel(reading.OdometerKm) + "</b> · " + dateLabel(reading.RecordedDate)}
	if car.OdometerKm > 0 && car.OdometerKm != reading.OdometerKm {
		metrics = append(metrics, "Текущий пробег: "+odometerLabel(car.OdometerKm))
	}
	lines := []string{"✅ <b>Пробег записан</b>", quoteBlock(metrics...)}
	if len(s.cars) > 1 {
		lines = append(lines, "<i>"+escapeHTML(s.active.Name)+"</i>")
	}
	msg := OutgoingMessage{
		HTML: true,
		Text: strings.Join(lines, "\n"),
	}
	if link := s.appLink("maintenance", ""); link != "" {
		msg.Buttons = [][]InlineButton{{appButton("ТО в гараже", link, "")}}
	} else if s.active.ID == s.state.ActiveCarID {
		msg.Buttons = [][]InlineButton{{upcoming.button("Ближайшие дела")}}
	}
	return msg
}

func receiptDetails(expense domain.Expense, items []domain.ReceiptItem) []string {
	var car, personal domain.Kopecks
	var rows []string
	for _, item := range items {
		if item.Personal {
			personal += item.Amount
			continue
		}
		car += item.Amount
		rows = append(rows, escapeHTML(truncateRunes(item.Name, 70))+" · "+domain.FormatRublesRU(item.Amount))
	}
	lines := []string{"<b>На машину записано " + domain.FormatRublesRU(car) + "</b>"}
	lines = append(lines, rows[:min(5, len(rows))]...)
	if len(rows) > 5 {
		lines = append(lines, fmt.Sprintf("Ещё покупок · %d", len(rows)-5))
	}
	if personal > 0 {
		lines = append(lines, "Личные покупки на "+domain.FormatRublesRU(personal)+" не учёл.")
	}
	date := expenseDateLabel(expense)
	if expense.AttachmentCount > 0 {
		date += " · Чек прикреплён"
	}
	return append(lines, date)
}

func (s *chatSession) intakeSaved(ctx context.Context, result domain.IntakeCommitResult, data domain.IntakeData) OutgoingMessage {
	items := data.ReceiptItems
	heading := "✅ <b>Записано</b>"
	if result.Expense != nil && result.Expense.Category == domain.Fuel {
		heading = "✅ <b>Заправка записана</b>"
	} else if result.Expense == nil && result.Reading != nil && len(result.ServiceLogs) == 0 {
		heading = "✅ <b>Пробег записан</b>"
	}
	lines := []string{heading}
	var summaryLines []string
	if result.Expense != nil && len(items) > 0 {
		summaryLines = receiptDetails(*result.Expense, items)
	} else if result.Expense != nil {
		summaryLines = strings.Split(expenseDetails(*result.Expense), "\n")
	} else if result.Reading != nil {
		summaryLines = []string{"<b>" + odometerLabel(result.Reading.OdometerKm) + "</b> · " + dateLabel(result.Reading.RecordedDate)}
	} else if len(result.ServiceLogs) > 0 {
		summaryLines = []string{dateLabel(result.ServiceLogs[0].DoneDate)}
	}
	if len(summaryLines) > 0 {
		lines = append(lines, quoteBlock(summaryLines...))
	}
	var extra []string
	for i, log := range result.ServiceLogs {
		if i == 3 {
			extra = append(extra, fmt.Sprintf("Ещё работ: %d", len(result.ServiceLogs)-3))
			break
		}
		line := escapeHTML(log.Title)
		if log.Amount != nil {
			line += " · " + s.formatAmount(*log.Amount)
		}
		extra = append(extra, line)
	}
	for i, update := range result.UpdatedMaintenance {
		if i == 3 {
			extra = append(extra, fmt.Sprintf("Ещё обновлено сроков · %d", len(result.UpdatedMaintenance)-3))
			break
		}
		line := "ТО обновлено · " + escapeHTML(update.Item.Title)
		var next []string
		if update.Item.DueDate != nil {
			next = append(next, dateLabel(*update.Item.DueDate))
		}
		if update.Item.DueOdometerKm != nil {
			next = append(next, odometerLabel(*update.Item.DueOdometerKm))
		}
		if len(next) > 0 {
			line += "\nСледующий срок · " + strings.Join(next, " или ")
		}
		extra = append(extra, line)
	}
	if len(extra) > 0 {
		lines = append(lines, quoteBlock(extra...))
	}
	if note := s.paidEstimateNote(ctx, data); note != "" {
		lines = append(lines, note)
	}
	if len(s.cars) > 1 {
		lines = append(lines, "<i>"+escapeHTML(s.active.Name)+"</i>")
	}
	msg := OutgoingMessage{HTML: true, Text: strings.Join(lines, "\n")}
	if s.active.ID == s.state.ActiveCarID {
		msg.Buttons = [][]InlineButton{{
			{Text: "Отменить запись", Style: "danger", CallbackData: fmt.Sprintf("undo:intake:%d", result.BatchID)},
		}}
	}
	if result.Expense != nil {
		s.addSavedExpenseInfo(ctx, &msg, *result.Expense)
	}
	return msg
}

func expenseDateLabel(expense domain.Expense) string {
	if expense.DatePrecision == domain.DateMonth {
		if day, err := time.Parse(time.DateOnly, expense.Date); err == nil {
			return escapeHTML(domain.FormatMonthRU(day))
		}
	}
	return dateLabel(expense.Date)
}

func expenseDetails(expense domain.Expense) string {
	details := []string{"<b>" + formatLedgerAmount(expense.Amount, expense.LedgerCurrency) + "</b>"}
	if expense.IsRefund {
		details = append(details, "Возврат")
	}
	if expense.Category != domain.Fuel {
		details = append(details, domain.CategoryLabelRU(expense.Category))
	}
	if expense.LitersML != nil {
		details = append(details, litersLabel(expense.LitersML))
	}
	if expense.Category == domain.Fuel && expense.TankStatus == domain.TankUnknown {
		details = append(details, "бак неизвестен")
	}
	if expense.OdometerKm != nil {
		details = append(details, odometerLabel(*expense.OdometerKm))
	}
	date := expenseDateLabel(expense)
	if expense.AttachmentCount > 0 {
		date += " · Чек прикреплён"
	}
	lines := []string{strings.Join(details, " · "), date}
	if expense.IsRefund && expense.RefundReason != "" {
		lines = append(lines, escapeHTML(truncateRunes(expense.RefundReason, 120)))
	}
	for i, item := range expense.LineItems {
		if i == 4 {
			lines = append(lines, fmt.Sprintf("Ещё позиций · %d", len(expense.LineItems)-4))
			break
		}
		lines = append(lines, escapeHTML(truncateRunes(item.Name, 60))+" · "+formatLedgerAmount(item.AmountKopecks, expense.LedgerCurrency))
	}
	return strings.Join(lines, "\n")
}

func (s *chatSession) expenseSaved(ctx context.Context, expense domain.Expense) OutgoingMessage {
	heading := "✅ <b>Расход записан</b>"
	if expense.Category == domain.Fuel {
		heading = "✅ <b>Заправка записана</b>"
	}
	lines := []string{heading, quoteBlock(expenseDetails(expense))}
	if expense.Comment != "" {
		lines = append(lines, "<i>"+escapeHTML(expense.Comment)+"</i>")
	}
	if len(s.cars) > 1 {
		lines = append(lines, "<i>"+escapeHTML(s.active.Name)+"</i>")
	}
	msg := OutgoingMessage{HTML: true, Text: strings.Join(lines, "\n")}
	if s.active.ID == s.state.ActiveCarID {
		msg.Buttons = [][]InlineButton{{{Text: "Отменить запись", Style: "danger", CallbackData: fmt.Sprintf("undo:exp:%d", expense.ID)}}}
	}
	s.addSavedExpenseInfo(ctx, &msg, expense)
	return msg
}

func (s *chatSession) expensePreview(ctx context.Context, state domain.TelegramChatState, draft ParsedExpense, notice string) OutgoingMessage {
	lines := []string{"📄 <b>Черновик расхода</b>"}
	if draft.BankNotice {
		lines[0] = "📄 <b>Покупка из банка</b>"
	}
	if draft.TemplateName != "" {
		lines[0] = "📄 <b>" + escapeHTML(draft.TemplateName) + "</b>"
	}
	if len(s.cars) > 1 {
		lines[0] += " · <i>" + escapeHTML(s.active.Name) + "</i>"
	}
	category := "Категория не выбрана"
	if draft.Category.Valid() {
		category = domain.CategoryLabelRU(draft.Category)
	}
	mixed := len(draft.ReceiptItems) > 0
	if mixed {
		category = "Итого по чеку"
	}
	details := category + " · Сумма не указана"
	if draft.Amount > 0 {
		details = category + " · <b>" + domain.FormatRublesRU(draft.Amount) + "</b>"
	}
	date := draft.Date
	if date == "" {
		date = s.clock().Format(time.DateOnly)
	}
	fields := []string{dateLabel(date)}
	if draft.LitersML != nil {
		fields = append(fields, litersLabel(draft.LitersML))
	}
	if draft.OdometerKm != nil {
		fields = append(fields, odometerLabel(*draft.OdometerKm))
	}
	if draft.Source == domain.Voice && draft.Category == domain.Fuel {
		tank := "неполный бак (частичная заправка)"
		if draft.FullTank {
			tank = "полный бак"
		}
		fields = append(fields, tank)
	}
	block := []string{details, strings.Join(fields, " · ")}
	if draft.Place != "" {
		block = append(block, "Место: "+escapeHTML(draft.Place))
	}
	if draft.Comment != "" {
		block = append(block, escapeHTML(draft.Comment))
	}
	if state.PendingFilePath != nil {
		block = append(block, "Чек прикрепится при сохранении.")
	}
	lines = append(lines, quoteBlock(block...))
	hint := "Проверьте данные. Чтобы изменить сумму или дату, напишите <code>950,50</code> или <code>вчера</code>."
	switch {
	case notice != "":
		hint = escapeHTML(notice)
	case mixed:
		hint = "Если это другая покупка, сохраните позиции чека отдельно. Личные покупки я пропущу."
	case draft.Amount == 0:
		hint = "Напишите сумму в рублях, например <code>950,50</code>."
	case !draft.Category.Valid():
		hint = "Выберите категорию. Перед сохранением можно исправить сумму."
	case draft.BankNotice && draft.Category == domain.Fuel:
		hint = "Можно добавить объём и пробег, например <code>42 л, 84 700 км</code>. Сумму или дату тоже можно исправить сообщением."
	}
	if draft.MultipleMatches {
		lines = append(lines, "", "<b>Возможный повтор</b> · За этот день есть несколько расходов на такую сумму.")
	} else if draft.DuplicateID != 0 {
		lines = append(lines, "", "<b>Возможный повтор</b> · За этот день уже есть расход на такую сумму.")
	}
	lines = append(lines, "", "<i>"+hint+"</i>")

	prefix := "tpl:" + draft.PreviewID + ":"
	var buttons [][]InlineButton
	if draft.DuplicateID != 0 && !draft.MultipleMatches {
		id := strconv.FormatInt(draft.DuplicateID, 10)
		if link := s.appLink("journal", id); link != "" {
			buttons = append(buttons, []InlineButton{appButton("Открыть найденную запись", link, "")})
		}
		if state.PendingFilePath != nil {
			buttons = append(buttons, []InlineButton{{Text: "Прикрепить к найденной записи", Style: "primary", CallbackData: prefix + "exp:" + id}})
		}
	}
	if mixed {
		buttons = append(buttons, []InlineButton{{Text: "Записать покупки отдельно", CallbackData: prefix + "split"}}, []InlineButton{{Text: "Отмена", CallbackData: prefix + "cancel"}})
		return OutgoingMessage{HTML: true, Text: strings.Join(lines, "\n"), Buttons: buttons}
	}
	if draft.Amount > 0 && draft.Category.Valid() {
		save := InlineButton{Text: "Сохранить", Style: "success", CallbackData: prefix + "save"}
		if draft.DuplicateID != 0 {
			save = InlineButton{Text: "Записать ещё раз", CallbackData: prefix + "duplicate"}
		}
		buttons = append(buttons, []InlineButton{save})
	}
	if (draft.BankNotice || draft.Source == domain.QR) && draft.Category == domain.Fuel {
		label := "Отметить полный бак"
		if draft.FullTank {
			label = "✓ Полный бак"
		}
		buttons = append(buttons, []InlineButton{{Text: label, CallbackData: prefix + "tank"}})
	}
	if !draft.Category.Valid() {
		buttons = append(buttons, categoryButtons(prefix+"cat:")...)
	}
	var actions []InlineButton
	if draft.Category.Valid() {
		actions = append(actions, InlineButton{Text: "Изменить", CallbackData: prefix + "categories"})
	}
	actions = append(actions, InlineButton{Text: "Отмена", CallbackData: prefix + "cancel"})
	buttons = append(buttons, actions)
	if state.PendingFilePath != nil && draft.TemplateID == nil && draft.DuplicateID == 0 {
		if targets := s.recentAttachmentTargets(ctx, prefix); len(targets) > 0 {
			lines = append(lines, "Можно прикрепить файл к одной из записей ниже.")
			buttons = append(buttons, targets...)
		}
	}
	return OutgoingMessage{HTML: true, Text: strings.Join(lines, "\n"), Buttons: buttons}
}

func (s *chatSession) appLink(tab, id string) string {
	return s.Service.appLink(s.active.ID, tab, id)
}

func (s *chatSession) appActionLink(tab, action string) string {
	return s.Service.appActionLink(s.active.ID, tab, action)
}

func (s *Service) appActionLink(carID domain.CarID, tab, action string) string {
	if s.publicURL == nil {
		return ""
	}
	link := *s.publicURL
	if link.Path == "" {
		link.Path = "/"
	}
	query := link.Query()
	if carID > 0 {
		query.Set("car", strconv.FormatInt(int64(carID), 10))
	}
	query.Del("item")
	query.Del("expense")
	query.Del("symptoms")
	query.Del("action")
	query.Del("bank")
	if action == "bank" {
		query.Set("tab", "expenses")
		query.Set("bank", "1")
	} else {
		if tab != "" {
			query.Set("tab", tab)
		}
		if action != "" {
			query.Set("action", action)
		}
	}
	link.RawQuery = query.Encode()
	return link.String()
}

func (s *Service) appLink(carID domain.CarID, tab, id string) string {
	if s.publicURL == nil {
		return ""
	}
	link := *s.publicURL
	if link.Path == "" {
		link.Path = "/"
	}
	query := link.Query()
	if carID > 0 {
		query.Set("car", strconv.FormatInt(int64(carID), 10))
	}
	if tab != "" {
		query.Del("item")
		query.Del("expense")
		query.Del("symptoms")
		if tab == "symptoms" {
			tab = "maintenance"
			query.Set("symptoms", "1")
		}
		query.Set("tab", tab)
		if id != "" {
			switch tab {
			case "journal":
				query.Set("expense", id)
			case "maintenance":
				query.Set("item", id)
			}
		}
	}
	link.RawQuery = query.Encode()
	return link.String()
}

func appButton(label, link, style string) InlineButton {
	button := InlineButton{Text: label, Style: style}
	if strings.HasPrefix(link, "https://") {
		button.WebAppURL = link
	} else {
		button.URL = link
	}
	return button
}

func (s *chatSession) sendPartsApp(ctx context.Context, chatID int64) {
	link := s.partsAppURL
	if link == "" && s.publicURL != nil {
		target := s.publicURL.JoinPath("parts/")
		target.RawQuery, target.Fragment, target.RawFragment = "", "", ""
		target.ForceQuery = false
		link = target.String()
	}
	target := outbound.ParseShopURL(link)
	if target == nil {
		s.reply(ctx, chatID, OutgoingMessage{Text: "Раздел «Запчасти и шины» пока недоступен."})
		return
	}

	link = target.String()
	button := appButton("Открыть запчасти и шины", link, "primary")
	if strings.EqualFold(target.Hostname(), "t.me") {
		button.URL, button.WebAppURL = link, ""
	}
	s.reply(ctx, chatID, OutgoingMessage{Text: "Запчасти и шины", Buttons: [][]InlineButton{{button}}})
}

func (s *chatSession) addSavedExpenseInfo(ctx context.Context, msg *OutgoingMessage, expense domain.Expense) {
	s.addExpenseLink(msg, expense.ID)
	// Saving has already succeeded. A failed summary must not prompt a retry.
	date, err := time.Parse(time.DateOnly, expense.Date)
	if err != nil {
		return
	}
	summaryCtx, cancel := context.WithTimeout(ctx, 200*time.Millisecond)
	defer cancel()
	summary, err := s.finance.SummaryForPeriod(summaryCtx, date.Format("2006-01"), domain.SummaryMonth)
	if err == nil || (summaryCtx.Err() == context.DeadlineExceeded && summary.TotalKopecks != nil) {
		msg.Text += "\n<i>" + savedExpenseMonth(date, summary, s.active.Currency) + "</i>"
	}
	if expense.Category == domain.Fuel && expense.OdometerKm == nil && s.active.ID == s.state.ActiveCarID &&
		expense.Date == s.clock().Format(time.DateOnly) && s.intakeEngine.CanReadImages() {
		msg.Text += "\n<i>Пришлите фото приборки без подписи в течение 15 минут, и я добавлю пробег к заправке.</i>"
	}
}

func savedExpenseMonth(date time.Time, summary domain.Summary, currency string) string {
	month := domain.FormatMonthRU(date)
	total := formatLedgerTotal(summary.TotalKopecks, currency)
	norm := summary.MonthlyNorm
	if norm == nil || norm.TotalKopecks.Sign() <= 0 {
		return month + " · всего " + total
	}
	if reason := norm.Reason; reason != nil && summary.TotalKopecks.Cmp(norm.TotalKopecks) > 0 {
		label := domain.CategoryLabelRU(reason.Category)
		switch reason.Category {
		case domain.Service:
			label = "ТО"
		case domain.Insurance:
			label = "Документы"
		case domain.Other:
			label = "Прочее"
		}
		return "Выше обычного · " + escapeHTML(label) + " " + formatLedgerTotal(reason.TotalKopecks, currency)
	}
	name, _, _ := strings.Cut(month, " ")
	return name + " " + strings.TrimSuffix(total, moneySuffix(currency)) + " из ~" + formatLedgerTotal(norm.TotalKopecks, currency)
}

func (s *chatSession) addExpenseLink(msg *OutgoingMessage, id int64) {
	if link := s.appLink("journal", strconv.FormatInt(id, 10)); link != "" {
		button := appButton("Открыть запись", link, "primary")
		if len(msg.Buttons) == 0 {
			msg.Buttons = [][]InlineButton{{button}}
		} else {
			msg.Buttons[0] = append([]InlineButton{button}, msg.Buttons[0]...)
		}
	}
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
