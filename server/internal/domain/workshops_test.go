package domain

import "testing"

func TestSummarizeWorkshops(t *testing.T) {
	records := []WorkshopRecord{
		{ID: 1, WorkshopInput: WorkshopInput{Name: "Авто Дом"}},
		{ID: 2, WorkshopInput: WorkshopInput{Name: "Без визитов"}},
	}
	logs := []RecurrenceLog{
		{ServiceLog: ServiceLog{ID: 1, Kind: LogRepair, Title: "Замена колодок", DoneDate: "2026-01-01", ExpenseID: new(int64(5))}},
		{ServiceLog: ServiceLog{ID: 2, Kind: LogService, Title: "Замена тормозной жидкости", DoneDate: "2026-01-01", ExpenseID: new(int64(5))}},
		{ServiceLog: ServiceLog{ID: 3, Kind: LogRepair, Title: "Ремонт колодок", DoneDate: "2026-03-01"}},
		{ServiceLog: ServiceLog{ID: 4, Kind: LogRepair, Title: "Ремонт колодок", DoneDate: "2027-01-03"}},
	}
	expenses := []Expense{
		{ID: 5, Date: "2026-01-01", Category: Service, Amount: 150000, Comment: "Заказ АВТО ДОМ"},
		{ID: 6, Date: "2026-02-01", Category: Service, Amount: 50001, Comment: "Авто Дом, диагностика"},
		{ID: 7, Date: "2026-02-01", Category: Fuel, Amount: 50000, Comment: "Возле Авто Дом"},
	}
	issues := []CarIssue{{ID: 1, Title: "Скрип колодок", ReportedDate: "2026-03-02"}}
	items := SummarizeWorkshops(records, logs, expenses, nil, issues, nil, "2027-01-03", nil)
	got := items[0]
	if got.ID != 1 || got.VisitCount != 2 || got.TotalSpentKopecks != 200001 ||
		got.AvgCheckKopecks == nil || *got.AvgCheckKopecks != 100000 ||
		got.LastVisitDate == nil || *got.LastVisitDate != "2026-02-01" || got.RecurrenceCount != 2 {
		t.Fatalf("summary: %+v", got)
	}
	if items[1].VisitCount != 0 || items[1].AvgCheckKopecks != nil || items[1].LastVisitDate != nil {
		t.Fatalf("workshop without visits: %+v", items[1])
	}
}

func TestSummarizeWorkshopsDeduplicatesSplitPaymentsAndResolvedRecurrence(t *testing.T) {
	records := []WorkshopRecord{{WorkshopInput: WorkshopInput{Name: "Авто Дом"}}}
	logs := []RecurrenceLog{
		{ServiceLog: ServiceLog{ID: 1, Kind: LogRepair, Title: "Замена колодок", DoneDate: "2026-01-01", ExpenseID: new(int64(5))}},
		{ServiceLog: ServiceLog{ID: 2, Kind: LogService, Title: "Замена тормозной жидкости", DoneDate: "2026-01-01", ExpenseID: new(int64(5))}},
		{ServiceLog: ServiceLog{ID: 3, Kind: LogRepair, Title: "Ремонт колодок", DoneDate: "2026-03-01", ExpenseID: new(int64(8))}},
		{ServiceLog: ServiceLog{ID: 4, Kind: LogRepair, Title: "Осмотр", DoneDate: "2026-03-01", ExpenseID: new(int64(8))}},
	}
	expenses := []Expense{
		{ID: 5, Date: "2026-01-01", Category: Service, Amount: 150000},
		{ID: 6, Date: "2026-01-02", Category: Service, Amount: 50000},
		{ID: 7, Date: "2026-01-03", Category: Service, Amount: 25000, Comment: "Авто Дом"},
		{ID: 8, Date: "2026-03-01", Category: Service, Amount: 90000},
	}
	payments := map[int64][]int64{1: {5, 6, 7}, 2: {5, 6}}
	issues := []CarIssue{{ID: 1, Status: IssueResolved, Title: "Скрип колодок", ReportedDate: "2026-02-28", ResolvedLogID: new(int64(4))}}
	got := SummarizeWorkshops(records, logs, expenses, payments, issues, nil, "2026-03-02", nil)[0]
	if got.VisitCount != 1 || got.TotalSpentKopecks != 225000 || got.RecurrenceCount != 1 {
		t.Fatalf("summary: %+v", got)
	}
}
