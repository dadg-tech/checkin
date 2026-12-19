package domain

import (
	"cmp"
	"slices"
	"strings"
)

type WorkshopInput struct {
	Name       string `json:"name"`
	MasterName string `json:"masterName"`
	Phone      string `json:"phone"`
	Address    string `json:"address"`
	Notes      string `json:"notes"`
	Rating     *int   `json:"rating"`
}

func (w WorkshopInput) Validate() error {
	if strings.TrimSpace(w.Name) == "" {
		return &ValidationError{"name", "Введите название СТО."}
	}
	for _, field := range []struct {
		name, value string
		max         int
	}{
		{"name", w.Name, 120}, {"masterName", w.MasterName, 80},
		{"phone", w.Phone, 40}, {"address", w.Address, 200}, {"notes", w.Notes, 500},
	} {
		if strings.ContainsRune(field.value, 0) {
			return &ValidationError{field.name, "Недопустимый символ в тексте."}
		}
		if err := ValidateLength(field.name, field.value, field.max); err != nil {
			return err
		}
	}
	if w.Rating != nil && (*w.Rating < 1 || *w.Rating > 5) {
		return &ValidationError{"rating", "Оценка должна быть от 1 до 5."}
	}
	return nil
}

type WorkshopRecord struct {
	WorkshopInput
	ID        int64         `json:"id"`
	CreatedBy *RecordAuthor `json:"createdBy,omitempty"`
	CreatedAt string        `json:"createdAt"`
	UpdatedAt string        `json:"updatedAt"`
}

type WorkshopSummary struct {
	WorkshopRecord
	VisitCount        int      `json:"visitCount"`
	TotalSpentKopecks Kopecks  `json:"totalSpentKopecks"`
	AvgCheckKopecks   *Kopecks `json:"avgCheckKopecks"`
	LastVisitDate     *string  `json:"lastVisitDate"`
	RecurrenceCount   int      `json:"recurrenceCount"`
}

type workshopVisit struct {
	date      string
	expenseID int64
	logID     int64
}

func logWorkshopVisit(log RecurrenceLog) workshopVisit {
	if log.ExpenseID != nil {
		return workshopVisit{date: log.DoneDate, expenseID: *log.ExpenseID}
	}
	return workshopVisit{date: log.DoneDate, logID: log.ID}
}

func SummarizeWorkshops(workshops []WorkshopRecord, logs []RecurrenceLog, expenses []Expense, paymentsByLog map[int64][]int64, issues []CarIssue, warranties []Warranty, today string, currentOdometerKm *int64) []WorkshopSummary {
	expenseByID := make(map[int64]Expense, len(expenses))
	for _, expense := range expenses {
		expenseByID[expense.ID] = expense
	}
	linked := make(map[int64]bool)
	paymentsByVisit := make(map[workshopVisit]map[int64]bool)
	for _, log := range logs {
		visit := logWorkshopVisit(log)
		ids := paymentsByLog[log.ID]
		if log.ExpenseID != nil && len(ids) == 0 {
			ids = []int64{*log.ExpenseID}
		}
		if len(ids) == 0 {
			continue
		}
		if paymentsByVisit[visit] == nil {
			paymentsByVisit[visit] = make(map[int64]bool)
		}
		for _, id := range ids {
			paymentsByVisit[visit][id] = true
			linked[id] = true
		}
	}
	items := make([]WorkshopSummary, 0, len(workshops))
	for _, workshop := range workshops {
		item := WorkshopSummary{WorkshopRecord: workshop}
		name := strings.ToLower(workshop.Name)
		visits := make(map[workshopVisit]bool)
		paid := make(map[int64]bool)
		var matched []RecurrenceLog
		addVisit := func(visit workshopVisit) bool {
			if visits[visit] {
				return false
			}
			visits[visit] = true

			if item.LastVisitDate == nil || visit.date > *item.LastVisitDate {
				item.LastVisitDate = &visit.date
			}
			return true
		}
		addPayment := func(id int64) {
			if expense, ok := expenseByID[id]; ok && !paid[id] {
				item.TotalSpentKopecks += expense.Amount
				paid[id] = true
			}
		}
		for _, log := range logs {
			if log.Kind == LogDocument {
				continue
			}
			visit := logWorkshopVisit(log)
			payments := paymentsByVisit[visit]
			matchesName := strings.Contains(strings.ToLower(log.Title+"\n"+log.Comment), name)
			for id := range payments {
				matchesName = matchesName || strings.Contains(strings.ToLower(expenseByID[id].Comment), name)
			}
			if !matchesName {
				continue
			}
			if addVisit(visit) {
				if len(payments) == 0 && log.Amount != nil {
					item.TotalSpentKopecks += *log.Amount
				}
				for id := range payments {
					addPayment(id)
				}
			}
			matched = append(matched, log)
		}
		for _, expense := range expenses {
			if expense.Category == Service && !linked[expense.ID] && strings.Contains(strings.ToLower(expense.Comment), name) {
				addVisit(workshopVisit{date: expense.Date, expenseID: expense.ID})
				addPayment(expense.ID)
			}
		}
		item.VisitCount = len(visits)
		if item.VisitCount > 0 {
			average := item.TotalSpentKopecks / Kopecks(item.VisitCount)
			item.AvgCheckKopecks = &average
		}
		item.RecurrenceCount = workshopRecurrences(matched, logs, issues, warranties, today, currentOdometerKm)
		items = append(items, item)
	}
	slices.SortFunc(items, func(a, b WorkshopSummary) int {
		return cmp.Or(cmp.Compare(b.VisitCount, a.VisitCount), cmp.Compare(b.TotalSpentKopecks, a.TotalSpentKopecks),
			cmp.Compare(a.Name, b.Name), cmp.Compare(a.ID, b.ID))
	})
	return items
}

func workshopRecurrences(matched, logs []RecurrenceLog, issues []CarIssue, warranties []Warranty, today string, odometer *int64) int {
	if len(matched) == 0 {
		return 0
	}
	evaluate := func(input RecurrenceInput) bool {
		input.Today, input.CurrentOdometerKm = today, odometer
		// The recurrence finder includes same-day work. A repeat must be later.
		input.WindowDays = RecurrenceWindowDays
		earlier := make([]RecurrenceLog, 0, len(matched))
		for _, log := range matched {
			if log.DoneDate < input.Date {
				earlier = append(earlier, log)
			}
		}
		return len(FindRecurrences(input, earlier, issues, warranties)) > 0
	}
	repeatedVisits := make(map[workshopVisit]bool)
	visitByLogID := make(map[int64]workshopVisit)
	for _, log := range logs {
		if log.Kind != LogRepair && log.Kind != LogService {
			continue
		}
		visit := logWorkshopVisit(log)
		visitByLogID[log.ID] = visit
		if !repeatedVisits[visit] && evaluate(RecurrenceInput{
			Subject: log.Title, Zones: log.Zones, Date: log.DoneDate, OdometerKm: log.OdometerKm,
		}) {
			repeatedVisits[visit] = true
		}
	}
	count := len(repeatedVisits)
	for _, issue := range issues {
		if issue.ResolvedLogID != nil && repeatedVisits[visitByLogID[*issue.ResolvedLogID]] {
			continue
		}
		if evaluate(RecurrenceInput{Subject: issue.Title + " " + issue.Description, Date: issue.ReportedDate, OdometerKm: issue.ReportedOdometerKm}) {
			count++
		}
	}
	return count
}
