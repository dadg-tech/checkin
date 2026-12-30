package botchat

import (
	"context"
	"fmt"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/domain"
)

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
