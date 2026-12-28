package store

import (
	"errors"
	"testing"

	"checkin/server/internal/domain"
)

func TestFamilyBudgetAndRolesMigrationUpDown(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 134)
	if _, err := provider.DownTo(ctx, 134); err != nil {
		t.Fatal(err)
	}
	car := migrationCar(t, db, 99040)
	memberID := migrationValue[domain.UserID](t, db, `INSERT INTO users (telegram_id, created_at, updated_at)
		VALUES (?, '2026-01-01', '2026-01-01') RETURNING id`, 99041)
	migrationExec(t, db, `INSERT INTO car_members (owner_user_id, car_id, member_user_id, role, created_at)
		VALUES (?, ?, ?, 'editor', '2026-01-01')`, car.scope.UserID, car.scope.CarID, memberID)
	inviteID := migrationValue[int64](t, db, `INSERT INTO garage_member_invites (owner_user_id, car_id, code, request_key, created_at)
		VALUES (?, ?, 'code-1', 'key-1', '2026-01-01') RETURNING id`, car.scope.UserID, car.scope.CarID)

	if _, err := provider.UpTo(ctx, 140); err != nil {
		t.Fatal(err)
	}
	migrationExec(t, db, `UPDATE car_members SET role = 'fuel_only' WHERE car_id = ? AND member_user_id = ?`, car.scope.CarID, memberID)
	if role := migrationValue[string](t, db, `SELECT role FROM garage_member_invites WHERE id = ?`, inviteID); role != "editor" {
		t.Fatalf("invite default role = %q", role)
	}
	migrationExec(t, db, `UPDATE garage_member_invites SET role = 'fuel_only' WHERE id = ?`, inviteID)
	migrationExec(t, db, `INSERT INTO car_family_budgets (car_id, monthly_limit_minor, split_mode, custom_shares_json, currency, updated_at)
		VALUES (?, 500000, 'custom', ?, 'RUB', '2026-01-01')`, car.scope.CarID, `{"1":10000}`)
	assertMigrationForeignKeys(t, db)

	if _, err := provider.DownTo(ctx, 134); err != nil {
		t.Fatal(err)
	}
	if role := migrationValue[string](t, db, `SELECT role FROM car_members WHERE car_id = ? AND member_user_id = ?`, car.scope.CarID, memberID); role != "editor" {
		t.Fatalf("fuel_only role after downgrade = %q", role)
	}
	if _, err := db.DB.ExecContext(ctx, "SELECT 1 FROM car_family_budgets LIMIT 1"); err == nil {
		t.Fatal("car_family_budgets survived down migration")
	}
	if _, err := db.DB.ExecContext(ctx, "SELECT role FROM garage_member_invites LIMIT 1"); err == nil {
		t.Fatal("garage_member_invites.role survived down migration")
	}
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM car_members WHERE car_id = ?", car.scope.CarID); count != 1 {
		t.Fatalf("car_members rows after downgrade = %d", count)
	}
	assertMigrationForeignKeys(t, db)
	if _, err := provider.UpTo(ctx, 140); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
}

func TestFamilyBudgetAndSettlementStore(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	for _, id := range []int64{99401, 99402, 99403} {
		if err := db.GrantWhitelist(ctx, id); err != nil {
			t.Fatal(err)
		}
	}
	ownerCar := provisionTestCar(t, db, 99401)
	ownerScope := ownerCar.scope
	ownerID := ownerScope.UserID

	editor, err := db.EnsureUserWithDefaultCar(ctx, 99402, "Редактор")
	if err != nil {
		t.Fatal(err)
	}
	fuelOnly, err := db.EnsureUserWithDefaultCar(ctx, 99403, "Заправщик")
	if err != nil {
		t.Fatal(err)
	}
	migrationExec(t, db, `INSERT INTO car_members (owner_user_id, car_id, member_user_id, role, created_at)
		VALUES (?, ?, ?, 'editor', ?)`, ownerID, ownerScope.CarID, editor.ID, domain.Timestamp())
	migrationExec(t, db, `INSERT INTO car_members (owner_user_id, car_id, member_user_id, role, created_at)
		VALUES (?, ?, ?, 'fuel_only', ?)`, ownerID, ownerScope.CarID, fuelOnly.ID, domain.Timestamp())

	defaults, err := ownerCar.FamilyBudget(ctx)
	if err != nil || defaults.SplitMode != domain.FamilySplitEqual || defaults.MonthlyLimitMinor != 0 || defaults.Currency != "RUB" || len(defaults.CustomShares) != 0 {
		t.Fatalf("default budget = %+v, err = %v", defaults, err)
	}
	saved, err := ownerCar.SaveFamilyBudget(ctx, domain.FamilyBudgetInput{
		MonthlyLimitMinor: 500000, SplitMode: domain.FamilySplitCustom,
		CustomShares: map[domain.UserID]int{ownerID: 6000, editor.ID: 4000},
	})
	if err != nil || saved.CustomShares[ownerID] != 6000 || saved.CustomShares[editor.ID] != 4000 || saved.Currency != "RUB" || saved.UpdatedAt == "" {
		t.Fatalf("saved budget = %+v, err = %v", saved, err)
	}
	reloaded, err := ownerCar.FamilyBudget(ctx)
	if err != nil || reloaded.MonthlyLimitMinor != 500000 || reloaded.SplitMode != domain.FamilySplitCustom || reloaded.CustomShares[editor.ID] != 4000 {
		t.Fatalf("reloaded budget = %+v, err = %v", reloaded, err)
	}
	editorScope, err := db.AuthorizeCar(ctx, editor.ID, ownerScope.CarID, PermRecordFuel)
	if err != nil || editorScope.Role != string(domain.RoleEditor) {
		t.Fatalf("editor scope = %+v, err = %v", editorScope, err)
	}
	if _, err := db.ForCar(editorScope).SaveFamilyBudget(ctx, domain.FamilyBudgetInput{MonthlyLimitMinor: 1, SplitMode: domain.FamilySplitEqual}); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("member budget write = %v", err)
	}
	if _, err := ownerCar.SaveFamilyBudget(ctx, domain.FamilyBudgetInput{
		MonthlyLimitMinor: 1, SplitMode: domain.FamilySplitCustom, CustomShares: map[domain.UserID]int{ownerID: 5000},
	}); err == nil {
		t.Fatal("incomplete custom shares accepted")
	}

	fuelScope, err := db.AuthorizeCar(ctx, fuelOnly.ID, ownerScope.CarID, PermRead)
	if err != nil || fuelScope.Role != string(domain.RoleFuelOnly) {
		t.Fatalf("fuel_only scope = %+v, err = %v", fuelScope, err)
	}
	if _, err = db.AuthorizeCar(ctx, fuelOnly.ID, ownerScope.CarID, PermRecordFuel); err != nil {
		t.Fatalf("fuel_only fuel record grant = %v", err)
	}
	if _, err = db.AuthorizeCar(ctx, fuelOnly.ID, ownerScope.CarID, PermRecord); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("fuel_only record grant = %v", err)
	}
	if _, err = db.AuthorizeCar(ctx, fuelOnly.ID, ownerScope.CarID, PermManage); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("fuel_only manage grant = %v", err)
	}
	fuelCar := db.ForCar(fuelScope)
	fuelCtx := WithActor(ctx, fuelOnly.ID)
	if _, _, err := fuelCar.CreateExpenseWithTemplate(fuelCtx, domain.Expense{
		Date: "2026-12-02", Category: domain.Wash, Amount: 1000, Source: domain.Manual,
	}, "fuel-only-wash", nil); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("fuel_only wash = %v", err)
	}
	ownFuel, _, err := fuelCar.CreateExpenseWithTemplate(fuelCtx, domain.Expense{
		Date: "2026-12-02", Category: domain.Fuel, Amount: 6000, OdometerKm: new(int64(12000)), Source: domain.Manual,
	}, "fuel-only-fuel", nil)
	if err != nil {
		t.Fatalf("fuel_only fuel = %v", err)
	}
	if _, err := fuelCar.UpdateExpense(fuelCtx, ownFuel.ID, func(e *domain.Expense) error {
		e.Comment = "ok"
		return nil
	}); err != nil {
		t.Fatalf("fuel_only edit own fuel = %v", err)
	}
	if _, err := fuelCar.UpdateExpense(fuelCtx, ownFuel.ID, func(e *domain.Expense) error {
		e.Category = domain.Wash
		e.TankStatus = domain.TankFull
		e.IsFullTank = true
		return nil
	}); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("fuel_only category change = %v", err)
	}

	ownerCtx := WithActor(ctx, ownerID)
	ownerFuel, _, err := ownerCar.CreateExpenseWithTemplate(ownerCtx, domain.Expense{
		Date: "2026-12-01", Category: domain.Fuel, Amount: 12000, Source: domain.Manual,
	}, "owner-fuel", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := ownerCar.CreateExpenseWithTemplate(ownerCtx, domain.Expense{
		Date: "2026-12-03", Category: domain.Wash, Amount: 3000, Source: domain.Manual,
	}, "owner-wash", nil); err != nil {
		t.Fatal(err)
	}
	if _, _, err := ownerCar.CreateExpenseWithTemplate(ownerCtx, domain.Expense{
		Date: "2026-11-30", Category: domain.Fuel, Amount: 5000, Source: domain.Manual,
	}, "out-of-range", nil); err != nil {
		t.Fatal(err)
	}
	editorCtx := WithActor(ctx, editor.ID)
	if _, _, err := db.ForCar(editorScope).CreateExpenseWithTemplate(editorCtx, domain.Expense{
		Date: "2026-12-04", Category: domain.Service, Amount: 6000, Source: domain.Manual,
	}, "editor-service", nil); err != nil {
		t.Fatal(err)
	}
	if _, err := fuelCar.UpdateExpense(fuelCtx, ownerFuel.ID, func(e *domain.Expense) error {
		e.Comment = "foreign"
		return nil
	}); !errors.Is(err, ErrRecordForbidden) {
		t.Fatalf("fuel_only edit owner expense = %v", err)
	}
	if _, err := fuelCar.DeleteExpenseWithAttachments(fuelCtx, ownerFuel.ID); !errors.Is(err, ErrRecordForbidden) {
		t.Fatalf("fuel_only delete owner expense = %v", err)
	}

	settlement, err := ownerCar.FamilySettlement(ctx, "2026-12-01", "2026-12-31")
	if err != nil {
		t.Fatal(err)
	}
	if settlement.TotalKopecks != 27000 || len(settlement.Drivers) != 3 {
		t.Fatalf("settlement = %+v", settlement)
	}
	var netSum int64
	balances := make(map[domain.UserID]int64)
	for _, driver := range settlement.Drivers {
		netSum += driver.NetKopecks
		balances[driver.ActorID] = driver.NetKopecks
	}
	if netSum != 0 {
		t.Fatalf("net sum = %d", netSum)
	}
	for _, transfer := range settlement.Transfers {
		balances[transfer.FromActorID] += transfer.AmountKopecks
		balances[transfer.ToActorID] -= transfer.AmountKopecks
	}
	for id, balance := range balances {
		if balance != 0 {
			t.Fatalf("balance %d = %d after transfers", id, balance)
		}
	}
	if settlement.Drivers[0].ActorID != ownerID || settlement.Drivers[0].PaidKopecks != 15000 || settlement.Drivers[0].ShareKopecks != 16200 || settlement.Drivers[0].NetKopecks != -1200 {
		t.Fatalf("owner custom settlement = %+v", settlement.Drivers[0])
	}
	if _, err := ownerCar.FamilySettlement(ctx, "2026-12-31", "2026-12-01"); err == nil {
		t.Fatal("reversed settlement range accepted")
	}
}
