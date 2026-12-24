package store

import (
	"context"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf16"
	"unicode/utf8"

	"checkin/server/internal/domain"
)

type EstimateReview struct {
	Text      string
	Questions []string
}

// ReviewEstimate does not create an agreed estimate or touch the expense draft.
// Use the same car-scoped, private records as the Mini App. The group report
// is optional, even when the owner has enabled participation.
func (s *MaintenanceRepo) ReviewEstimate(ctx context.Context, text string, now time.Time) (EstimateReview, error) {
	estimate := domain.ParseEstimate(text)
	if len(estimate.Rows) == 0 {
		return EstimateReview{Text: "Проверка сметы\n" + estimate.Warning + "\nПоставьте цену в конце строки."}, nil
	}
	today := now.Format(time.DateOnly)
	book, err := s.ServiceBook(ctx)
	if err != nil {
		return EstimateReview{}, err
	}
	guarantees, err := s.Warranties(ctx, today)
	if err != nil {
		return EstimateReview{}, err
	}
	var club BMWClubReport
	if s.clubOwner(ctx) && slices.ContainsFunc(estimate.Rows, func(row domain.EstimateRow) bool {
		return domain.SuggestOperation(row.Name) != ""
	}) {
		club, err = s.owner.BMWClub(ctx, now)
	}
	answer := estimateAdvice(estimate, book, guarantees, today, club)
	if err != nil {
		answer.Text += "\nЦены BMW Club сейчас недоступны."
	}
	return answer, nil
}

var estimateWords = regexp.MustCompile(`[\p{L}\d]+`)
var estimateDigits = regexp.MustCompile(`\d`)

// A normalized label is a hint, never permission to accept a quote. Preserve
// the order of numbers in part codes, and keep labor distinct from parts.
func estimateKey(label string, subject bool) string {
	name := strings.ReplaceAll(strings.ToLower(label), "ё", "е")
	if code := domain.SuggestOperation(name); !subject && code != "" {
		return "op:" + code
	}
	words := estimateWords.FindAllString(name, -1)
	if subject {
		words = slices.DeleteFunc(words, func(word string) bool {
			switch word {
			case "замена", "работа", "по", "ремонт", "диагностика", "установка":
				return true
			}
			return false
		})
	}
	for i, word := range words {
		switch word {
		case "масла":
			words[i] = "масло"
		case "фильтра", "фильтры":
			words[i] = "фильтр"
		case "колодок":
			words[i] = "колодки"
		case "свечей":
			words[i] = "свечи"
		case "передних":
			words[i] = "передние"
		case "задних":
			words[i] = "задние"
		case "тормозных":
			words[i] = "тормозные"
		case "моторного":
			words[i] = "моторное"
		}
	}
	if !estimateDigits.MatchString(name) {
		slices.Sort(words)
	}
	return strings.Join(words, " ")
}

func estimateAdvice(estimate domain.Estimate, book ServiceBook, guarantees []domain.Warranty, today string, club BMWClubReport) EstimateReview {
	var result strings.Builder
	money := domain.FormatRublesRU
	fmt.Fprintf(&result, "Проверка сметы · %s\nПо строкам (%d) — %s", book.Car.Name, len(estimate.Rows), money(estimate.Total))
	var questions []string
	markupByLine := make(map[int][]string)
	for _, flag := range domain.EstimateMarkupFlags(estimate) {
		markupByLine[flag.Line] = append(markupByLine[flag.Line], flag.Message)
		questions = append(questions, flag.Question)
	}
	if estimate.Quoted != nil {
		fmt.Fprintf(&result, "\nИтого в смете — %s.", money(*estimate.Quoted))
		if diff := *estimate.Quoted - estimate.Total; diff != 0 {
			if diff < 0 {
				diff = -diff
			}
			fmt.Fprintf(&result, " Разница %s.", money(diff))
			questions = append(questions, "Что объясняет разницу между суммой позиций и итогом?")
		} else {
			result.WriteString(" Суммы совпадают.")
		}
	}
	if estimate.Warning != "" {
		result.WriteString("\n" + estimate.Warning)
	}
	if n := len(estimate.Skipped); n != 0 {
		fmt.Fprintf(&result, "\nВне расчёта строк — %d. Сверьте позиции с оригиналом.", n)
	}

	last := map[string]ServiceBookWork{}
	parts := map[string]string{}
	for _, work := range book.Works {
		if work.DoneDate > today {
			continue
		}
		keys := []string{estimateKey(work.Title, false)}
		if work.Operation != "" {
			keys = append(keys, "op:"+work.Operation)
		}
		for _, key := range keys {
			if work.DoneDate > last[key].DoneDate {
				last[key] = work
			}
		}
		for _, part := range work.Parts {
			code := strings.Join(estimateWords.FindAllString(strings.ToLower(part.Manufacturer+part.SKU), -1), "")
			if utf8.RuneCountInString(code) >= 4 && work.DoneDate > parts[code] {
				parts[code] = work.DoneDate
			}
		}
	}
	seen := map[string]int{}
	var findings, plain []string
	for _, row := range estimate.Rows {
		key := estimateKey(row.Name, false)
		label := row.Name
		operation := domain.SuggestOperation(label)
		if operation != "" {
			label = domain.OperationTitle(operation)
		}
		if name := []rune(label); len(name) > 60 {
			label = string(name[:59]) + "…"
		}
		prefix := fmt.Sprintf("%d. %s · %s", row.Line, label, money(row.Amount))
		notes := markupByLine[row.Line]
		if first, found := seen[key]; found {
			notes = append(notes, fmt.Sprintf("Возможный повтор строки %d.", first))
			questions = append(questions, fmt.Sprintf("Чем различаются позиции %d и %d?", first, row.Line))
		} else {
			seen[key] = row.Line
		}
		if row.InferredColumns {
			notes = append(notes, "Проверьте цену и сумму строки в оригинале.")
		}
		if row.Calculated != nil && *row.Calculated != row.Amount {
			notes = append(notes, "Количество × цена даёт "+money(*row.Calculated)+".")
			questions = append(questions, fmt.Sprintf("Как рассчитана сумма в строке %d с учётом скидок?", row.Line))
		}
		work, found := last[key]
		if found {
			when := "В истории — " + domain.FormatDateRU(work.DoneDate)
			if work.OdometerKm != nil {
				when += " · " + domain.FormatOdometerRU(*work.OdometerKm)
			}
			if work.AmountKopecks != nil {
				when += " · " + money(*work.AmountKopecks)
			}
			notes = append(notes, when+".")
			if work.DoneDate >= domain.AddCalendarDays(today, -90) {
				questions = append(questions, fmt.Sprintf("Строка %d. Работу делали %s. Почему её предлагают повторить?", row.Line, domain.FormatDateRU(work.DoneDate)))
			}
		}
		subject := estimateKey(row.Name, true)
		for _, w := range guarantees {
			if w.Expired || w.StartDate > today || w.EndDate < today {
				continue
			}
			linked := found && (w.ServiceLogID != nil && *w.ServiceLogID == work.ID ||
				w.ExpenseID != nil && work.ExpenseID != nil && *w.ExpenseID == *work.ExpenseID)
			if !linked && (subject == "" || estimateKey(w.Title, true) != subject) {
				continue
			}
			until := domain.FormatDateRU(w.EndDate)
			if w.EndKm != nil {
				until += " или до " + domain.FormatOdometerRU(*w.EndKm)
			}
			notes = append(notes, "Возможна гарантия до "+until+".")
			questions = append(questions, fmt.Sprintf("Можно ли выполнить работу по строке %d по гарантии?", row.Line))
			break
		}
		if date := installedSKUDate(row.Name, parts); date != "" {
			notes = append(notes, "Такой артикул ставили "+domain.FormatDateRU(date)+".")
		}
		if operation != "" && club.Variant != "" {
			hints, above := clubEstimateHints(club, operation, row.WithMaterials, row.Amount)
			notes = append(notes, hints...)
			if above {
				message := "Сумма выше диапазона. Уточните состав работ."
				if row.WithMaterials == nil {
					message = "Сумма выше диапазона даже с материалами. Уточните состав работ."
				}
				notes = append(notes, message)
				questions = append(questions, fmt.Sprintf("Строка %d. Какие дополнительные работы или материалы входят в эту цену?", row.Line))
			}
		}
		if len(notes) > 0 {
			findings = append(findings, prefix+"\n"+strings.Join(notes, " "))
		} else {
			plain = append(plain, prefix)
		}
	}
	// Prioritise findings over plain rows and keep room for questions in chat.
	shown, length := 0, len(utf16.Encode([]rune(result.String())))
	for _, line := range append(findings, plain...) {
		length += 2 + len(utf16.Encode([]rune(line)))
		if length > 2500 {
			break
		}
		result.WriteString("\n\n" + line)
		shown++
	}
	if shown < len(estimate.Rows) {
		fmt.Fprintf(&result, "\nЕщё строк — %d. Проверьте их отдельно.", len(estimate.Rows)-shown)
	}
	questions = append(questions, "Сколько отдельно стоят работа и материалы, какие артикулы и количество включены?",
		"Какие работы нужны сейчас и чем это подтверждается?")
	result.WriteString("\n\nВопросы мастеру")
	questions = questions[:min(4, len(questions))]
	for _, question := range questions {
		result.WriteString("\n• " + question)
	}
	return EstimateReview{Text: result.String(), Questions: questions}
}

func installedSKUDate(name string, parts map[string]string) string {
	if len(parts) == 0 {
		return ""
	}
	words := strings.Fields(strings.ToLower(name))
	var best, date string
	for i := range words {
		var code string
		for _, token := range words[i:] {
			code += strings.Join(estimateWords.FindAllString(token, -1), "")
			if len(code) > utf8.UTFMax*(80+80) { // manufacturer and SKU
				break
			}
			if len(code) > len(best) && parts[code] != "" {
				best, date = code, parts[code]
			}
		}
	}
	return date
}

func clubEstimateHints(club BMWClubReport, operation string, withMaterials *bool, amount domain.Kopecks) ([]string, bool) {
	var hints []string
	var hasMaterials bool
	var upper int64
	money := func(v int64) string { return domain.FormatRublesRU(domain.Kopecks(v)) }
	distribution := func(r ClubRange) string {
		return fmt.Sprintf("обычно %s–%s, средняя %s", money(r.LowKopecks), money(r.HighKopecks), money(r.MedianKopecks))
	}
	for _, materials := range []bool{false, true} {
		if withMaterials != nil && materials != *withMaterials {
			continue
		}
		var best *ClubPrice
		for i, p := range club.Prices {
			if p.Operation == operation && p.WithMaterials == materials && p.Owners >= clubMinOwners &&
				(p.City == "" || p.City == club.City) && (best == nil || p.City != "") {
				best = &club.Prices[i]
			}
		}
		if best == nil {
			continue
		}
		area, scope := best.City, "без материалов"
		if area == "" {
			area = "по всем городам"
		}
		if materials {
			scope = "с материалами"
			hasMaterials = true
		}
		upper = max(upper, best.Total.HighKopecks)
		hint := fmt.Sprintf("BMW Club · %s · %d+ владельцев · %s · %s", area, best.Owners, scope, distribution(best.Total))
		if median := best.Total.MedianKopecks; withMaterials != nil && median > 0 {
			diff := int64(amount) - median
			sign := "+"
			if diff < 0 {
				sign, diff = "−", -diff
			}
			percent := (diff*100 + median/2) / median
			if percent == 0 {
				sign = ""
			}
			hint += fmt.Sprintf(". Ваша цена %s%d%% к средней цене", sign, percent)
		}
		if materials {
			hint += ". Работа · " + distribution(best.Labor) + ". Материалы · " + distribution(best.Materials)
		}
		hints = append(hints, hint+".")
	}
	if len(hints) == 0 {
		return []string{"Для этой операции и состава в BMW Club нужны цены от 10 владельцев с тем же шасси и двигателем за 12 полных месяцев."}, false
	}
	hints = append(hints, clubCohortKey(club.Variant)+" · "+domain.FormatDateRU(club.From)+" — "+domain.FormatDateRU(club.To)+".")
	if withMaterials == nil {
		hints = append(hints, "Для сравнения добавьте перед ценой «с материалами» или «без материалов».")
	}
	return hints, upper > 0 && (withMaterials != nil || hasMaterials) && int64(amount) > upper
}
