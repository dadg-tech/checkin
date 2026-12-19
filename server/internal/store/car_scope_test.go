package store

import (
	"errors"
	"slices"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestCarStoreExpenseScope(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	first := provisionTestCar(t, db, 101)
	otherUser := provisionTestCar(t, db, 202)
	if err := db.GrantWhitelist(ctx, 101); err != nil {
		t.Fatal(err)
	}
	secondCar, err := db.CreateCar(ctx, first.scope.UserID, "Вторая машина")
	if err != nil {
		t.Fatal(err)
	}
	secondScope, err := db.CarScope(ctx, first.scope.UserID, secondCar.ID)
	if err != nil {
		t.Fatal(err)
	}
	second := db.ForCar(secondScope)

	const key = "shared-key"
	km, liters := int64(1000), int64(20000)
	expense := domain.Expense{
		Date: "2026-12-01", Category: domain.Fuel, Amount: 100000,
		LitersML: &liters, OdometerKm: &km, Source: domain.Manual,
	}
	saved, created, err := first.CreateExpenseWithTemplate(ctx, expense, key, nil)
	if err != nil || !created {
		t.Fatalf("create expense: created=%t err=%v", created, err)
	}
	for _, scoped := range []*CarStore{second, otherUser} {
		if _, err := scoped.ExpenseByKey(ctx, key); !errors.Is(err, ErrNotFound) {
			t.Fatalf("expense lookup in car %d: %v", scoped.scope.CarID, err)
		}
		fuel := expense
		newKm := int64(5000)
		fuel.OdometerKm, fuel.Amount, fuel.Date = &newKm, 240000, "2026-12-02"
		independent, created, err := scoped.CreateExpenseWithTemplate(ctx, fuel, key, nil)
		if err != nil || !created || independent.ID == saved.ID {
			t.Fatalf("create independent expense: %+v, created=%t err=%v", independent, created, err)
		}
		replayed, created, err := scoped.CreateExpenseWithTemplate(ctx, expense, key, nil)
		if err != nil || created || replayed.ID != independent.ID {
			t.Fatalf("replay expense: %+v, created=%t err=%v", replayed, created, err)
		}
		if _, err := scoped.DeleteExpenseWithAttachments(ctx, saved.ID); !errors.Is(err, ErrNotFound) {
			t.Fatalf("delete expense in car %d: %v", scoped.scope.CarID, err)
		}
	}

	file := domain.Attachment{
		ExpenseID: &saved.ID, FilePath: "receipt.jpg", ContentType: "image/jpeg", SizeBytes: 12,
	}
	if _, err := otherUser.CreateAttachment(ctx, file); !errors.Is(err, ErrNotFound) {
		t.Fatalf("link attachment to foreign expense: %v", err)
	}
	attachment, err := first.CreateAttachment(ctx, file)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := otherUser.Attachment(ctx, attachment.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("retrieve foreign attachment: %v", err)
	}
	if _, err := second.AttachmentsForExpense(ctx, saved.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("list attachments for a different car's expense: %v", err)
	}

	search, err := first.Search(ctx, domain.SearchFilter{})
	if err != nil || len(search.Expenses) != 1 || search.Expenses[0].ID != saved.ID ||
		search.Expenses[0].AttachmentCount != 1 || search.TotalExpenseKopecks.Int64() != int64(expense.Amount) {
		t.Fatalf("scoped search: %+v, err=%v", search, err)
	}
	otherMonth := expense
	otherMonth.Date = "2027-01-05"
	if _, _, err := otherUser.CreateExpenseWithTemplate(ctx, otherMonth, "", nil); err != nil {
		t.Fatal(err)
	}
	summary, err := first.SummaryForPeriod(ctx, "2026-12", domain.SummaryMonth)
	if err != nil || summary.TotalKopecks.Int64() != int64(expense.Amount) || !slices.Equal(summary.AvailableMonths, []string{"2026-12"}) {
		t.Fatalf("scoped summary: %+v, err=%v", summary, err)
	}
	monthly, err := first.MonthlyExpenses(ctx, time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	december, january := monthly[len(monthly)-2], monthly[len(monthly)-1]
	if december.EntryCount != 1 || december.TotalKopecks.Int64() != int64(expense.Amount) || january.EntryCount != 0 {
		t.Fatalf("scoped monthly totals: December=%+v, January=%+v", december, january)
	}
	car, err := first.Car(ctx)
	if err != nil || car.OdometerKm != km || car.FuelStats.LastPricePerLiterKopecks == nil || car.FuelStats.LastPricePerLiterKopecks.Int64() != 5000 {
		t.Fatalf("scoped odometer and fuel price: %+v, err=%v", car, err)
	}
	paths, err := first.DeleteExpenseWithAttachments(ctx, saved.ID)
	if err != nil || !slices.Equal(paths, []string{file.FilePath}) {
		t.Fatalf("delete own expense: paths=%v err=%v", paths, err)
	}
	car, err = first.Car(ctx)
	if err != nil || car.OdometerKm != 0 {
		t.Fatalf("reconcile after deletion: %+v, err=%v", car, err)
	}
}

func TestCarStoreMaintenanceLinksAndReminders(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	first := provisionTestCar(t, db, 101)
	second := provisionTestCar(t, db, 202)
	const day = "2026-12-01"
	due := "2027-01-01"
	maintenance := domain.NewMaintenance(domain.MaintenanceService)
	maintenance.Title, maintenance.DueDate = "Замена масла", &due
	item, err := first.CreateMaintenance(ctx, maintenance, day)
	if err != nil {
		t.Fatal(err)
	}
	work := domain.CreateServiceLogInput{
		WorkInput: domain.WorkInput{DoneDate: day}, Kind: domain.LogService,
		Title: "Замена масла", MaintenanceItemID: &item.ID,
	}
	var validation *domain.ValidationError
	if _, _, err := second.CreateServiceLog(ctx, work, "work"); !errors.As(err, &validation) || validation.Field != "maintenanceItemId" {
		t.Fatalf("link service log to foreign maintenance: %v", err)
	}
	log, created, err := first.CreateServiceLog(ctx, work, "work")
	if err != nil || !created {
		t.Fatalf("link service log to own maintenance: created=%t err=%v", created, err)
	}
	work.MaintenanceItemID = nil
	otherLog, created, err := second.CreateServiceLog(ctx, work, "work")
	if err != nil || !created || otherLog.Log.ID == log.Log.ID || otherLog.Car.ID != int64(second.scope.CarID) {
		t.Fatalf("reuse service key in another car: %+v, created=%t err=%v", otherLog, created, err)
	}
	if err := second.DeleteMaintenance(ctx, item.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("delete foreign maintenance: %v", err)
	}
	otherItem, err := second.CreateMaintenance(ctx, maintenance, day)
	if err != nil {
		t.Fatal(err)
	}
	delivery := domain.ReminderDelivery{
		MaintenanceItemID: item.ID, DedupKey: "due", Stage: domain.ReminderDueSoon, SentAt: domain.Timestamp(),
	}
	if err := first.RecordReminderDelivery(ctx, delivery); err != nil {
		t.Fatal(err)
	}
	if recorded, err := second.ReminderDelivered(ctx, delivery.DedupKey); err != nil || recorded {
		t.Fatalf("foreign reminder matched: recorded=%t err=%v", recorded, err)
	}
	delivery.MaintenanceItemID = otherItem.ID
	if err := second.RecordReminderDelivery(ctx, delivery); err != nil {
		t.Fatal(err)
	}
	if err := first.DeleteMaintenance(ctx, item.ID); err != nil {
		t.Fatal(err)
	}
	logs, err := first.ServiceLogs(ctx)
	if err != nil || len(logs) != 1 || logs[0].ID != log.Log.ID || logs[0].MaintenanceItemID != nil {
		t.Fatalf("delete maintenance preserves unlinked service history: %+v, err=%v", logs, err)
	}
	deliveries, err := second.ReminderDeliveries(ctx)
	if err != nil || len(deliveries) != 1 || deliveries[0].MaintenanceItemID != otherItem.ID {
		t.Fatalf("delete maintenance preserves other cars' reminders: %+v, err=%v", deliveries, err)
	}
}

func TestCarStoreFuelPassportTiresAndServiceBook(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	first := provisionTestCar(t, db, 303)
	second := provisionTestCar(t, db, 404)

	km, liters := int64(10_000), int64(10_000)
	full := domain.Expense{
		Date: "2026-01-01", Category: domain.Fuel, Amount: 50_000,
		LitersML: &liters, OdometerKm: &km, Source: domain.Manual, IsFullTank: true,
	}
	saved, created, err := first.CreateExpenseWithTemplate(ctx, full, "fuel-anchor", nil)
	if err != nil || !created || !saved.IsFullTank || saved.MissedPrevious {
		t.Fatalf("create full tank: %+v created=%t err=%v", saved, created, err)
	}
	laterKm, laterLiters := int64(11_000), int64(50_000)
	next := full
	next.Date, next.Amount, next.OdometerKm, next.LitersML = "2026-01-10", 250_000, &laterKm, &laterLiters
	if _, _, err = first.CreateExpenseWithTemplate(ctx, next, "fuel-next", nil); err != nil {
		t.Fatal(err)
	}
	missed := next
	missed.Date, missed.MissedPrevious = "2026-01-11", true
	if _, _, err = second.CreateExpenseWithTemplate(ctx, missed, "fuel-next", nil); err != nil {
		t.Fatal(err)
	}

	if _, err := first.SaveCarCheatSheet(ctx, domain.CarCheatSheet{
		Fluids: domain.CarCheatSheetFluids{FuelTankLiters: "60 л"},
	}); err != nil {
		t.Fatal(err)
	}
	car, err := first.Car(ctx)
	if err != nil || car.FuelStats.AvgLitersPer100Km == nil || *car.FuelStats.AvgLitersPer100Km != 5 ||
		car.FuelStats.Baseline90dLitersPer100Km == nil || *car.FuelStats.Baseline90dLitersPer100Km != 5 ||
		car.FuelStats.EstimatedRangeKm == nil || *car.FuelStats.EstimatedRangeKm != 1200 ||
		car.FuelStats.ConsumptionAnomalyPercent != nil {
		t.Fatalf("scoped consumption: %+v err=%v", car.FuelStats, err)
	}
	otherCar, err := second.Car(ctx)
	if err != nil || otherCar.FuelStats.AvgLitersPer100Km != nil ||
		otherCar.FuelStats.Baseline90dLitersPer100Km != nil || otherCar.FuelStats.TankVolumeLiters != nil {
		t.Fatalf("other car consumption leaked: %+v err=%v", otherCar.FuelStats, err)
	}
	history, err := first.FuelHistory(ctx, "2026-01-01", "2026-01-31")
	if err != nil || len(history.Prices) != 2 || len(history.Consumption) != 2 ||
		history.Consumption[0].LitersPer100Km != nil || history.Consumption[1].LitersPer100Km == nil ||
		*history.Consumption[1].LitersPer100Km != 5 {
		t.Fatalf("scoped fuel history: %+v err=%v", history, err)
	}
	otherHistory, err := second.FuelHistory(ctx, "2026-01-01", "2026-01-31")
	if err != nil || len(otherHistory.Prices) != 1 || len(otherHistory.Consumption) != 1 || otherHistory.Consumption[0].LitersPer100Km != nil {
		t.Fatalf("other car fuel history: %+v err=%v", otherHistory, err)
	}
	skipped, err := first.ImportExpenses(ctx, []domain.Expense{full}, true)
	if err != nil || skipped.Skipped != 1 || skipped.Imported != 0 {
		t.Fatalf("import skips the same fuel flags: %+v err=%v", skipped, err)
	}
	full.MissedPrevious = true
	imported, err := first.ImportExpenses(ctx, []domain.Expense{full}, true)
	if err != nil || imported.Imported != 1 || imported.Skipped != 0 {
		t.Fatalf("import keeps a different missed-previous flag: %+v err=%v", imported, err)
	}

	const today = "2026-04-01"
	if _, _, err = first.CreateReading(ctx, 10_000, "2026-01-01"); err != nil {
		t.Fatal(err)
	}
	if _, _, err = first.CreateReading(ctx, 11_200, "2026-03-22"); err != nil {
		t.Fatal(err)
	}
	dueKm := int64(11_320)
	item := domain.NewMaintenance(domain.MaintenanceService)
	item.Title, item.DueOdometerKm = "Плановое ТО", &dueKm
	if _, err = first.CreateMaintenance(ctx, item, today); err != nil {
		t.Fatal(err)
	}
	if _, err = second.CreateMaintenance(ctx, item, today); err != nil {
		t.Fatal(err)
	}
	_, firstItems, err := first.Maintenance(ctx, today)
	if err != nil || len(firstItems) != 1 || firstItems[0].EstimatedDueDate == nil || *firstItems[0].EstimatedDueDate != "2026-04-09" {
		t.Fatalf("scoped forecast: %+v err=%v", firstItems, err)
	}
	_, secondItems, err := second.Maintenance(ctx, today)
	if err != nil || len(secondItems) != 1 || secondItems[0].EstimatedDueDate != nil {
		t.Fatalf("other car forecast leaked: %+v err=%v", secondItems, err)
	}

	const vin = "1HGCM82650A000000"
	passport := domain.CarPassport{VIN: vin, Items: []domain.CarPassportItem{{Key: "Масло", Value: "5W-30"}}}
	if err = first.SaveCarPassport(ctx, passport); err != nil {
		t.Fatal(err)
	}
	gotPassport, err := first.CarPassport(ctx)
	if err != nil || gotPassport.VIN != vin || len(gotPassport.Items) != 1 || gotPassport.Items[0].Value != "5W-30" {
		t.Fatalf("passport = %+v err=%v", gotPassport, err)
	}
	otherPassport, err := second.CarPassport(ctx)
	if err != nil || otherPassport.VIN != "" || len(otherPassport.Items) != 0 {
		t.Fatalf("other car passport leaked: %+v err=%v", otherPassport, err)
	}

	purchase := "2023-10-01"
	if err = first.UpdateTireSet(ctx, domain.WinterTires, domain.TireSetDetails{
		Model: "Hakkapeliitta 10", Size: "205/55 R16", PurchaseDate: &purchase, StorageLocation: "Гараж",
	}); err != nil {
		t.Fatal(err)
	}
	change := domain.TireChangeoverInput{Season: domain.SummerTires, Date: "2024-04-15", OdometerKm: 45_000}
	if err = first.SaveTireChangeover(ctx, 0, change); err != nil {
		t.Fatal(err)
	}
	if err = second.SaveTireChangeover(ctx, 0, change); err != nil {
		t.Fatalf("same changeover on another car: %v", err)
	}
	tires, err := first.Tires(ctx)
	if err != nil || len(tires.Sets) != 2 || tires.Sets[1].Model != "Hakkapeliitta 10" || len(tires.Changeovers) != 1 {
		t.Fatalf("scoped tires: %+v err=%v", tires, err)
	}
	otherTires, err := second.Tires(ctx)
	if err != nil || len(otherTires.Sets) != 2 || otherTires.Sets[1].Model != "" || len(otherTires.Changeovers) != 1 || otherTires.Changeovers[0].ID == tires.Changeovers[0].ID {
		t.Fatalf("other car tires leaked: %+v err=%v", otherTires, err)
	}
	if err = second.SaveTireChangeover(ctx, tires.Changeovers[0].ID, change); !errors.Is(err, ErrNotFound) {
		t.Fatalf("update foreign changeover: %v", err)
	}

	logKm := int64(12_000)
	log, created, err := first.CreateServiceLog(ctx, domain.CreateServiceLogInput{
		WorkInput: domain.WorkInput{DoneDate: "2026-12-01", OdometerKm: &logKm},
		Kind:      domain.LogService,
		Title:     "Замена колодок",
	}, "pads")
	if err != nil || !created {
		t.Fatalf("create service log: created=%t err=%v", created, err)
	}
	book, err := first.ServiceBook(ctx)
	if err != nil || book.Car.OdometerKm != logKm || len(book.Works) != 1 || book.Works[0].ID != log.Log.ID {
		t.Fatalf("scoped service book: %+v err=%v", book, err)
	}
	var sawServiceReading bool
	for _, reading := range book.Readings {
		if reading.OdometerKm == logKm && reading.RecordedDate == "2026-12-01" && reading.Source == "service" {
			sawServiceReading = true
		}
	}
	if !sawServiceReading {
		t.Fatalf("service book readings = %+v", book.Readings)
	}
	otherBook, err := second.ServiceBook(ctx)
	if err != nil || otherBook.Car.OdometerKm != laterKm || len(otherBook.Works) != 0 {
		t.Fatalf("other car service book leaked: %+v err=%v", otherBook, err)
	}
	for _, reading := range otherBook.Readings {
		if reading.OdometerKm == logKm {
			t.Fatalf("other car service book contains the first car's reading: %+v", otherBook.Readings)
		}
	}
}
