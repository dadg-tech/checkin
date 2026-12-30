package ai

import (
	"fmt"
	"strings"
	"time"

	"checkin/server/internal/domain"
)

func buildLocalScenario(scenario ScenarioID, input ScenarioContext) ScenarioResult {
	definition := scenarioDefinition(scenario)
	result := ScenarioResult{ScenarioID: scenario, Title: definition.Title, Provider: "local", Insights: []ScenarioInsight{}}
	switch scenario {
	case ScenarioTripPrep:
		buildTripPrep(&result, input)
	case ScenarioFuelSpike:
		buildFuelSpike(&result, input)
	case ScenarioTwoYearForecast:
		buildTwoYearForecast(&result, input)
	case ScenarioResaleReadiness:
		buildResaleReadiness(&result, input)
	}
	return sanitizeScenarioResult(result, input.CarName)
}

func sanitizeScenarioResult(result ScenarioResult, carName string) ScenarioResult {
	result.Summary = sanitizeScenarioOutputText(result.Summary, carName)
	for i := range result.Insights {
		result.Insights[i].Text = sanitizeScenarioOutputText(result.Insights[i].Text, carName)
		result.Insights[i].Source.Label = sanitizeScenarioOutputText(result.Insights[i].Source.Label, carName)
		if result.Insights[i].Source.Label == "" {
			result.Insights[i].Source.Label = result.Insights[i].Source.SourceType
		}
	}
	result.Sources = collectScenarioSources(result.Insights)
	return result
}

func collectScenarioSources(insights []ScenarioInsight) []ScenarioSource {
	sources := make([]ScenarioSource, 0, len(insights))
	seen := map[string]bool{}
	for _, insight := range insights {
		key := scenarioSourceKey(insight.Source.SourceType, insight.Source.SourceID)
		if insight.Source.SourceType == "" || seen[key] {
			continue
		}
		seen[key] = true
		sources = append(sources, insight.Source)
	}
	return sources
}

func safeSource(kind string, id int64, label string) ScenarioSource {
	label = sanitizeScenarioOutputText(label)
	if label == "" {
		label = kind
	}
	return ScenarioSource{SourceType: kind, SourceID: id, Label: label}
}

func carSource(input ScenarioContext) ScenarioSource {
	return safeSource("car", input.CarID, "Данные автомобиля")
}

func addInsight(result *ScenarioResult, text string, source ScenarioSource) {
	text = sanitizeScenarioOutputText(text)
	if text == "" {
		return
	}
	result.Insights = append(result.Insights, ScenarioInsight{Text: text, Source: source})
}

func buildTripPrep(result *ScenarioResult, input ScenarioContext) {
	urgent := 0
	for _, item := range input.Maintenance {
		label := safeSource("maintenance", item.ID, item.Title)
		switch item.Status {
		case "overdue", "due_soon":
			urgent++
			prefix := "Просрочено"
			if item.Status == "due_soon" {
				prefix = "Скоро"
			}
			addInsight(result, fmt.Sprintf("%s: %s. Срок: %s.", prefix, item.Title, scenarioDueLabel(item)), label)
		}
	}
	for _, issue := range input.Issues {
		if issue.Status != "open" {
			continue
		}
		urgent++
		addInsight(result, fmt.Sprintf("Открытая проблема: %s (%s).", issue.Title, issue.Severity), safeSource("issue", issue.ID, issue.Title))
	}
	if len(result.Insights) == 0 {
		addInsight(result, "Явных срочных задач по записям нет. Проверьте давление в шинах, свет и документы перед выездом.", carSource(input))
	}
	if urgent > 0 {
		result.Summary = fmt.Sprintf("К поездке есть %d срочных задач. Разберите просроченные работы и открытые проблемы до выезда.", urgent)
	} else {
		result.Summary = "Срочных задач по записям нет. Перед поездкой стоит проверить расходники и документы."
	}
}

func buildFuelSpike(result *ScenarioResult, input ScenarioContext) {
	stats := input.FuelStats
	recent, previous := scenarioFuelWindows(input.Expenses, scenarioToday(input))
	latestFuel := latestExpenseOfCategory(input.Expenses, domain.Fuel)
	hasFuel := stats.AvgLitersPer100Km != nil || recent.fills > 0 || latestFuel != nil
	if !hasFuel {
		result.Summary = "Заправок пока нет. Добавьте несколько заполнений бака, чтобы оценить расход и цены."
		addInsight(result, "Недостаточно заправок для анализа расхода топлива.", carSource(input))
		return
	}
	source := carSource(input)
	if latestFuel != nil {
		source = safeSource("expense", latestFuel.ID, expenseSourceLabel(*latestFuel))
	}
	if stats.ConsumptionAnomalyPercent != nil {
		avg, baseline := 0.0, 0.0
		if stats.AvgLitersPer100Km != nil {
			avg = *stats.AvgLitersPer100Km
		}
		if stats.Baseline90dLitersPer100Km != nil {
			baseline = *stats.Baseline90dLitersPer100Km
		}
		result.Summary = fmt.Sprintf("Расход топлива выше обычного на %d%%: %.1f л/100 км против %.1f л/100 км за предыдущие 90 дней.", *stats.ConsumptionAnomalyPercent, avg, baseline)
		addInsight(result, fmt.Sprintf("Текущий средний расход — %.1f л/100 км, базовый — %.1f л/100 км.", avg, baseline), source)
	} else if stats.AvgLitersPer100Km != nil {
		result.Summary = fmt.Sprintf("Резкого роста расхода не видно: средний расход %.1f л/100 км.", *stats.AvgLitersPer100Km)
		addInsight(result, fmt.Sprintf("Средний расход по заполнениям бака — %.1f л/100 км.", *stats.AvgLitersPer100Km), source)
	} else {
		result.Summary = "Заполнений бака пока мало для точного расхода. Ниже — объём и цены последних заправок."
	}
	addInsight(result, fmt.Sprintf("За последние 30 дней: %d заправок, %.1f л; за предыдущие 30 дней: %d заправок, %.1f л.", recent.fills, recent.liters, previous.fills, previous.liters), source)
	if recent.pricePerLiter > 0 && previous.pricePerLiter > 0 {
		change := (recent.pricePerLiter - previous.pricePerLiter) / previous.pricePerLiter * 100
		switch {
		case change > 1:
			addInsight(result, fmt.Sprintf("Средняя цена литра выросла примерно на %.0f%% за 30 дней.", change), source)
		case change < -1:
			addInsight(result, fmt.Sprintf("Средняя цена литра снизилась примерно на %.0f%% за 30 дней.", -change), source)
		default:
			addInsight(result, "Средняя цена литра за 30 дней почти не изменилась.", source)
		}
	}
	if latestFuel != nil {
		addInsight(result, fmt.Sprintf("Последняя заправка: %s, %.1f л.", latestFuel.Date, litersOf(*latestFuel)), source)
	}
}

func latestExpenseOfCategory(expenses []ScenarioExpense, category domain.Category) *ScenarioExpense {
	var latest *ScenarioExpense
	for i := range expenses {
		expense := &expenses[i]
		if expense.Category != category || expense.Refund {
			continue
		}
		if latest == nil || expense.Date > latest.Date || (expense.Date == latest.Date && expense.ID > latest.ID) {
			latest = expense
		}
	}
	return latest
}

func litersOf(expense ScenarioExpense) float64 {
	if expense.LitersML == nil {
		return 0
	}
	return float64(*expense.LitersML) / 1000
}

func buildTwoYearForecast(result *ScenarioResult, input ScenarioContext) {
	today := scenarioToday(input)
	current, err := time.Parse(time.DateOnly, today)
	if err != nil {
		current = time.Now()
	}
	recentStart := current.AddDate(-1, 0, 0).Format(time.DateOnly)
	priorStart := current.AddDate(-2, 0, 0).Format(time.DateOnly)
	tomorrow := current.AddDate(0, 0, 1).Format(time.DateOnly)
	recentTotal := scenarioNetTotal(input.Expenses, recentStart, tomorrow)
	priorTotal := scenarioNetTotal(input.Expenses, priorStart, recentStart)
	latest := latestExpenseOfCategoryAny(input.Expenses)
	source := carSource(input)
	if latest != nil {
		source = safeSource("expense", latest.ID, expenseSourceLabel(*latest))
	}
	if recentTotal <= 0 && len(input.Expenses) == 0 {
		result.Summary = "Расходов за последние два года нет. Добавьте записи, чтобы построить ориентир."
		addInsight(result, "Недостаточно данных для прогноза расходов.", source)
		return
	}
	months := 0
	seenMonths := map[string]bool{}
	for _, expense := range input.Expenses {
		if expense.Refund || expense.Date < recentStart || expense.Date > today || len(expense.Date) < 7 {
			continue
		}
		seenMonths[expense.Date[:7]] = true
	}
	months = len(seenMonths)
	growth := int64(0)
	if priorTotal > 0 {
		growth = (recentTotal - priorTotal) * 10000 / priorTotal
		if growth < -5000 {
			growth = -5000
		}
		if growth > 10000 {
			growth = 10000
		}
	}
	projected12 := recentTotal * (10000 + growth) / 10000
	projected24 := projected12 + projected12*(10000+growth)/10000
	currency := input.Currency
	result.Summary = fmt.Sprintf("Ориентир без новых обязательств: %s на 12 месяцев и %s на 24 месяца.", scenarioMoney(domain.Kopecks(projected12), currency), scenarioMoney(domain.Kopecks(projected24), currency))
	addInsight(result, fmt.Sprintf("Средний расход по месяцу с записями — %s; учтено месяцев: %d.", scenarioMoney(domain.Kopecks(projected12/int64(max(1, months))), currency), months), source)
	if priorTotal > 0 {
		if growth >= 0 {
			addInsight(result, fmt.Sprintf("Расходы за последние 12 месяцев выше предыдущих на %d%%; прогноз учитывает этот темп.", growth/100), source)
		} else {
			addInsight(result, fmt.Sprintf("Расходы за последние 12 месяцев ниже предыдущих на %d%%.", -growth/100), source)
		}
	} else {
		addInsight(result, "Для сравнения с прошлым годом недостаточно истории; прогноз повторяет последние 12 месяцев.", source)
	}
	if len(input.Maintenance) > 0 {
		addInsight(result, fmt.Sprintf("В плане обслуживания учтено задач: %d; их стоимость в прогноз не добавлена.", len(input.Maintenance)), carSource(input))
	}
}

func latestExpenseOfCategoryAny(expenses []ScenarioExpense) *ScenarioExpense {
	var latest *ScenarioExpense
	for i := range expenses {
		expense := &expenses[i]
		if expense.Refund {
			continue
		}
		if latest == nil || expense.Date > latest.Date || (expense.Date == latest.Date && expense.ID > latest.ID) {
			latest = expense
		}
	}
	return latest
}

func latestReading(readings []ScenarioReading) *ScenarioReading {
	var latest *ScenarioReading
	for i := range readings {
		reading := &readings[i]
		if latest == nil || reading.Date > latest.Date || (reading.Date == latest.Date && reading.OdometerKm > latest.OdometerKm) {
			latest = reading
		}
	}
	return latest
}

func buildResaleReadiness(result *ScenarioResult, input ScenarioContext) {
	openIssues := 0
	for _, issue := range input.Issues {
		if issue.Status == "open" {
			openIssues++
		}
	}
	overdue := 0
	for _, item := range input.Maintenance {
		if item.Status == "overdue" {
			overdue++
		}
	}
	score := 100 - openIssues*15 - overdue*10
	if len(input.ServiceLogs) == 0 {
		score -= 20
	}
	if score < 0 {
		score = 0
	}
	if score > 100 {
		score = 100
	}
	result.Summary = fmt.Sprintf("Готовность к продаже: %d/100. Записей об обслуживании: %d, открытых проблем: %d, просроченных работ: %d.", score, len(input.ServiceLogs), openIssues, overdue)

	latestLog := latestServiceLog(input.ServiceLogs)
	if latestLog != nil {
		addInsight(result, fmt.Sprintf("Последняя работа: %s «%s» от %s.", latestLog.Kind, latestLog.Title, latestLog.Date), safeSource("service_log", latestLog.ID, latestLog.Title))
	} else {
		addInsight(result, "В истории пока нет записей об обслуживании или ремонте.", carSource(input))
	}
	for _, issue := range input.Issues {
		if issue.Status != "open" {
			continue
		}
		addInsight(result, fmt.Sprintf("Открытая проблема: %s (%s).", issue.Title, issue.Severity), safeSource("issue", issue.ID, issue.Title))
	}
	for _, item := range input.Maintenance {
		if item.Status != "overdue" {
			continue
		}
		addInsight(result, fmt.Sprintf("Просроченная работа: %s. Срок: %s.", item.Title, scenarioDueLabel(item)), safeSource("maintenance", item.ID, item.Title))
	}
	if reading := latestReading(input.Readings); reading != nil {
		addInsight(result, fmt.Sprintf("Последнее показание пробега: %d км от %s.", reading.OdometerKm, reading.Date), safeSource("reading", reading.ID, "Показание пробега"))
	}
	if len(result.Insights) == 0 {
		addInsight(result, "Данных для оценки готовности к продаже пока мало.", carSource(input))
	}
}

func latestServiceLog(logs []ScenarioServiceLog) *ScenarioServiceLog {
	var latest *ScenarioServiceLog
	for i := range logs {
		entry := &logs[i]
		if entry.Kind != string(domain.LogService) && entry.Kind != string(domain.LogRepair) {
			continue
		}
		if latest == nil || entry.Date > latest.Date || (entry.Date == latest.Date && entry.ID > latest.ID) {
			latest = entry
		}
	}
	return latest
}

func scenarioMoney(amount domain.Kopecks, currency string) string {
	if currency == "" || strings.EqualFold(currency, "RUB") {
		return advisoryMoney(amount)
	}
	whole, fraction := amount/100, amount%100
	if fraction < 0 {
		fraction = -fraction
	}
	return fmt.Sprintf("%d,%02d %s", whole, fraction, currency)
}
