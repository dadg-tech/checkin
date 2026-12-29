package store

import (
	"encoding/json"
	"errors"
	"slices"
	"testing"

	"checkin/server/internal/domain"
)

func savedPlaceFixture(id, name string) domain.SavedPlace {
	rate := int64(15000)
	return domain.SavedPlace{
		ID: id, Name: name, Category: domain.SavedPlaceCategoryParking,
		Address: "Ленина, 1", Note: "у входа", Latitude: 55.75123, Longitude: 37.61857,
		Favorite: true, ExpenseIDs: []int64{11}, ServiceLogIDs: []int64{22},
		Parking:   &domain.SavedPlaceParking{CityCode: "msk", ZoneCode: "1001", HourlyRateKopecks: &rate},
		CreatedAt: 1000, UpdatedAt: 2000,
	}
}

func TestSavedPlacesArePrivatePerActorAndCar(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	if err := db.GrantWhitelist(ctx, 101); err != nil {
		t.Fatal(err)
	}
	owner := provisionTestCar(t, db, 101)
	ownerPlace := savedPlaceFixture("11111111-1111-4111-8111-111111111111", "Owner parking")

	saved, err := owner.SaveSavedPlaces(ctx, []domain.SavedPlace{ownerPlace}, nil, false)
	if err != nil || saved.UpdatedAt == nil || len(saved.Places) != 1 {
		t.Fatalf("save owner places: %+v, %v", saved, err)
	}
	got, err := owner.SavedPlaces(ctx)
	if err != nil || len(got.Places) != 1 || got.Places[0].Name != ownerPlace.Name || got.Places[0].Parking == nil ||
		got.Places[0].Parking.HourlyRateKopecks == nil || *got.Places[0].Parking.HourlyRateKopecks != 15000 {
		t.Fatalf("owner places round trip: %+v, %v", got, err)
	}

	invite, _, err := db.CreateFamilyInvite(ctx, owner.scope.UserID, owner.scope.CarID, "saved-places")
	if err != nil {
		t.Fatal(err)
	}
	editor, err := db.AdmitGarageMember(ctx, 202, "Редактор", invite.code)
	if err != nil {
		t.Fatal(err)
	}
	scope, err := db.AuthorizeCar(ctx, editor.ID, owner.scope.CarID, PermRecord)
	if err != nil {
		t.Fatal(err)
	}
	editorCar := db.ForCar(scope)
	empty, err := editorCar.SavedPlaces(ctx)
	if err != nil || len(empty.Places) != 0 || empty.UpdatedAt != nil {
		t.Fatalf("editor sees foreign places: %+v, %v", empty, err)
	}
	editorPlace := savedPlaceFixture("22222222-2222-4222-8222-222222222222", "Editor parking")
	if _, err := editorCar.SaveSavedPlaces(ctx, []domain.SavedPlace{editorPlace}, nil, false); err != nil {
		t.Fatalf("save editor places: %v", err)
	}
	ownerAfter, err := owner.SavedPlaces(ctx)
	if err != nil || len(ownerAfter.Places) != 1 || ownerAfter.Places[0].ID != ownerPlace.ID {
		t.Fatalf("editor changed owner places: %+v, %v", ownerAfter, err)
	}
	editorAfter, err := editorCar.SavedPlaces(ctx)
	if err != nil || len(editorAfter.Places) != 1 || editorAfter.Places[0].ID != editorPlace.ID {
		t.Fatalf("editor places = %+v, %v", editorAfter, err)
	}

	if err := db.ArchiveCar(ctx, owner.scope.UserID, owner.scope.CarID); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.SaveSavedPlaces(ctx, []domain.SavedPlace{ownerPlace}, nil, false); !errors.Is(err, ErrNotFound) {
		t.Fatalf("archived car save = %v", err)
	}
	archived, err := owner.SavedPlaces(ctx)
	if err != nil || len(archived.Places) != 1 {
		t.Fatalf("archived car read = %+v, %v", archived, err)
	}
	if _, err := db.DeleteCar(ctx, owner.scope.UserID, owner.scope.CarID); err != nil {
		t.Fatal(err)
	}
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM saved_places WHERE car_id = ?", owner.scope.CarID); count != 0 {
		t.Fatalf("saved places after car deletion = %d", count)
	}
	assertMigrationForeignKeys(t, db)
}

func TestSavedPlacesValidationRejectsInvalidPayloads(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 101)
	valid := savedPlaceFixture("11111111-1111-4111-8111-111111111111", "Fuel")
	valid.Category = domain.SavedPlaceCategoryFuel
	valid.Parking = nil
	if _, err := car.SaveSavedPlaces(ctx, []domain.SavedPlace{valid}, nil, false); err != nil {
		t.Fatal(err)
	}
	invalid := []struct {
		name  string
		place domain.SavedPlace
	}{
		{"empty name", func() domain.SavedPlace { p := valid; p.Name = "  "; return p }()},
		{"bad category", func() domain.SavedPlace { p := valid; p.Category = "other"; return p }()},
		{"bad latitude", func() domain.SavedPlace { p := valid; p.Latitude = 91; return p }()},
		{"parking on fuel", func() domain.SavedPlace { p := valid; p.Parking = &domain.SavedPlaceParking{}; return p }()},
		{"duplicate id", func() domain.SavedPlace { p := valid; return p }()},
	}
	for _, tc := range invalid {
		var err error
		if tc.name == "duplicate id" {
			_, err = car.SaveSavedPlaces(ctx, []domain.SavedPlace{valid, valid}, nil, false)
		} else {
			_, err = car.SaveSavedPlaces(ctx, []domain.SavedPlace{tc.place}, nil, false)
		}
		var validation *domain.ValidationError
		if !errors.As(err, &validation) {
			t.Fatalf("%s: error = %v, want validation error", tc.name, err)
		}
	}
}

func TestSavedPlaceHistoryIncludesOldLinksAndRecentRecords(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	if err := db.GrantWhitelist(ctx, 101); err != nil {
		t.Fatal(err)
	}
	car := provisionTestCar(t, db, 101)
	const dates = `WITH RECURSIVE rows(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM rows WHERE n < 205)`
	migrationExec(t, db, dates+`
		INSERT INTO expenses (id, car_id, category, entry_date, amount_kopecks, created_at, updated_at)
		SELECT n, ?, 'parking', '2026-01-01', 100, '', '' FROM rows`, car.scope.CarID)
	migrationExec(t, db, dates+`
		INSERT INTO service_logs (id, car_id, kind, title, done_date, created_at, updated_at)
		SELECT n, ?, 'service', 'Service', '2026-01-01', '', '' FROM rows`, car.scope.CarID)
	migrationExec(t, db, `
		INSERT INTO expenses (id, car_id, category, entry_date, amount_kopecks, created_at, updated_at)
		VALUES (206, ?1, 'other', '2026-02-01', 100, '', ''), (207, ?1, 'other', '2026-02-01', 100, '', '')`, car.scope.CarID)
	otherCar := provisionTestCar(t, db, 202)
	migrationExec(t, db, `
		INSERT INTO expenses (id, car_id, category, entry_date, amount_kopecks, created_at, updated_at)
		VALUES (208, ?, 'parking', '2026-02-01', 100, '', '')`, otherCar.scope.CarID)
	migrationExec(t, db, `
		INSERT INTO service_logs (id, car_id, kind, title, done_date, created_at, updated_at)
		VALUES (206, ?, 'service', 'Foreign service log', '2026-02-01', '', '')`, otherCar.scope.CarID)

	first := savedPlaceFixture("11111111-1111-4111-8111-111111111111", "First pin")
	first.ExpenseIDs = []int64{1, 205, 207, 208}
	first.ServiceLogIDs = []int64{1, 205, 206}
	second := savedPlaceFixture("22222222-2222-4222-8222-222222222222", "Second pin")
	second.ExpenseIDs = []int64{2}
	second.ServiceLogIDs = []int64{2}
	second.DismissedExpenseIDs = []int64{2, 4, 4}
	saved, err := car.SaveSavedPlaces(ctx, []domain.SavedPlace{first, second}, nil, false)
	if err != nil || !slices.Equal(saved.Places[1].DismissedExpenseIDs, []int64{4}) {
		t.Fatalf("save normalized places = %+v, %v", saved, err)
	}
	history, err := car.SavedPlaceHistory(ctx)
	if err != nil {
		t.Fatal(err)
	}
	wantExpenses := []int64{207}
	var wantLogs []int64
	for id := int64(205); id >= 6; id-- {
		wantExpenses = append(wantExpenses, id)
		wantLogs = append(wantLogs, id)
	}
	wantExpenses = append(wantExpenses, 2, 1)
	wantLogs = append(wantLogs, 2, 1)
	var gotExpenses, gotLogs []int64
	for _, expense := range history.Expenses {
		gotExpenses = append(gotExpenses, expense.ID)
	}
	for _, log := range history.ServiceLogs {
		gotLogs = append(gotLogs, log.ID)
	}
	if !slices.Equal(gotExpenses, wantExpenses) || !slices.Equal(gotLogs, wantLogs) {
		t.Fatalf("unexpected history IDs: expenses=%v logs=%v", gotExpenses, gotLogs)
	}

	invite, _, err := db.CreateFamilyInviteRole(ctx, car.scope.UserID, car.scope.CarID, "saved-history", string(domain.RoleFuelOnly))
	if err != nil {
		t.Fatal(err)
	}
	member, err := db.AdmitGarageMember(ctx, 303, "", invite.code)
	if err != nil {
		t.Fatal(err)
	}
	scope, err := db.AuthorizeCar(ctx, member.ID, car.scope.CarID, PermRead)
	if err != nil {
		t.Fatal(err)
	}
	memberHistory, err := db.ForCar(scope).SavedPlaceHistory(ctx)
	if err != nil || len(memberHistory.Expenses) != 200 || len(memberHistory.ServiceLogs) != 200 {
		t.Fatalf("member history has %d expenses and %d logs, error %v", len(memberHistory.Expenses), len(memberHistory.ServiceLogs), err)
	}
}

func TestSavedPlacesMergePreservesIndependentEditsAndDeletions(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 101)
	p1 := savedPlaceFixture("11111111-1111-4111-8111-111111111111", "One")
	p2 := savedPlaceFixture("22222222-2222-4222-8222-222222222222", "Two")
	p3 := savedPlaceFixture("33333333-3333-4333-8333-333333333333", "Three")
	p4 := savedPlaceFixture("44444444-4444-4444-8444-444444444444", "Four")
	for _, place := range []*domain.SavedPlace{&p1, &p2, &p3, &p4} {
		place.ExpenseIDs, place.ServiceLogIDs = nil, nil
	}

	if _, err := car.SaveSavedPlaces(ctx, []domain.SavedPlace{p1, p2}, nil, false); err != nil {
		t.Fatal(err)
	}
	server, err := car.SaveSavedPlaces(ctx, []domain.SavedPlace{p1, p3}, []domain.SavedPlace{p1, p2}, true)
	if err != nil || len(server.Conflicts) != 0 || len(server.Places) != 2 {
		t.Fatalf("server edit: %+v, %v", server, err)
	}
	merged, err := car.SaveSavedPlaces(ctx, []domain.SavedPlace{p1, p2, p4}, []domain.SavedPlace{p1, p2}, true)
	if err != nil || len(merged.Conflicts) != 0 {
		t.Fatalf("merge independent edits: %+v, %v", merged, err)
	}
	gotIDs := make([]string, 0, len(merged.Places))
	for _, place := range merged.Places {
		gotIDs = append(gotIDs, place.ID)
	}
	wantIDs := []string{p1.ID, p3.ID, p4.ID}
	if !slices.Equal(gotIDs, wantIDs) {
		t.Fatalf("merged ids = %v, want %v", gotIDs, wantIDs)
	}

	serverDeleted, err := car.SaveSavedPlaces(ctx, []domain.SavedPlace{p3, p4}, []domain.SavedPlace{p1, p3, p4}, true)
	if err != nil || len(serverDeleted.Conflicts) != 0 || len(serverDeleted.Places) != 2 {
		t.Fatalf("server delete: %+v, %v", serverDeleted, err)
	}
	bothDeleted, err := car.SaveSavedPlaces(ctx, []domain.SavedPlace{p3, p4}, []domain.SavedPlace{p1, p3, p4}, true)
	if err != nil || len(bothDeleted.Conflicts) != 0 || len(bothDeleted.Places) != 2 {
		t.Fatalf("both delete: %+v, %v", bothDeleted, err)
	}

	edited := p4
	edited.Name = "Four edited on another device"
	edited.UpdatedAt = 3000
	if _, err := car.SaveSavedPlaces(ctx, []domain.SavedPlace{p3, edited}, []domain.SavedPlace{p3, p4}, true); err != nil {
		t.Fatal(err)
	}
	conflicted, err := car.SaveSavedPlaces(ctx, []domain.SavedPlace{p3}, []domain.SavedPlace{p3, p4}, true)
	if err != nil || len(conflicted.Conflicts) != 1 {
		t.Fatalf("same-pin deletion conflict: %+v, %v", conflicted, err)
	}
	conflict := conflicted.Conflicts[0]
	if conflict.ID != p4.ID || conflict.Name != edited.Name || conflict.Reason != "deleted_locally_edited_server" ||
		conflict.Local != nil || conflict.Server == nil || conflict.Server.Name != edited.Name {
		t.Fatalf("conflict = %+v", conflict)
	}
	if len(conflicted.Places) != 2 || conflicted.Places[1].Name != edited.Name {
		t.Fatalf("server version should remain while conflict is unresolved: %+v", conflicted.Places)
	}

	keptServer, err := car.SavedPlaces(ctx)
	if err != nil || len(keptServer.Places) != 2 {
		t.Fatalf("server version after conflict = %+v, %v", keptServer, err)
	}
	resolved, err := car.SaveSavedPlaces(ctx, []domain.SavedPlace{p3}, keptServer.Places, true)
	if err != nil || len(resolved.Conflicts) != 0 || len(resolved.Places) != 1 || resolved.Places[0].ID != p3.ID {
		t.Fatalf("resolve local deletion: %+v, %v", resolved, err)
	}
}

func TestSavedPlacesCrossPinLinkConflictAndResolution(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	car := provisionTestCar(t, openStoreForCarTest(t), 101)
	first := savedPlaceFixture("11111111-1111-4111-8111-111111111111", "First")
	second := savedPlaceFixture("22222222-2222-4222-8222-222222222222", "Second")
	serverPin, clientPin := first, second
	first.ExpenseIDs, first.ServiceLogIDs = nil, nil
	second.ExpenseIDs, second.ServiceLogIDs = nil, nil
	base := []domain.SavedPlace{first, second}
	if _, err := car.SaveSavedPlaces(ctx, base, nil, false); err != nil {
		t.Fatal(err)
	}
	for _, linked := range []domain.SavedPlace{
		{ID: second.ID, Name: second.Name, Category: second.Category, ExpenseIDs: clientPin.ExpenseIDs},
		{ID: second.ID, Name: second.Name, Category: second.Category, ServiceLogIDs: clientPin.ServiceLogIDs},
	} {
		_, err := car.SaveSavedPlaces(ctx, []domain.SavedPlace{serverPin, linked}, nil, false)
		var validation *domain.ValidationError
		if !errors.As(err, &validation) || validation.Field != "places" {
			t.Fatalf("direct save with duplicate link: %v", err)
		}
	}
	if _, err := car.SaveSavedPlaces(ctx, []domain.SavedPlace{serverPin, second}, base, true); err != nil {
		t.Fatal(err)
	}
	merged, err := car.SaveSavedPlaces(ctx, []domain.SavedPlace{first, clientPin}, base, true)
	if err != nil || len(merged.Conflicts) != 1 || merged.Conflicts[0].ID != second.ID ||
		merged.Conflicts[0].Local == nil || merged.Conflicts[0].Server == nil {
		t.Fatalf("merge conflict = %+v, %v", merged, err)
	}
	persisted, err := car.SavedPlaces(ctx)
	if err != nil || len(persisted.Places) != 2 ||
		!slices.Equal(persisted.Places[0].ExpenseIDs, serverPin.ExpenseIDs) ||
		!slices.Equal(persisted.Places[0].ServiceLogIDs, serverPin.ServiceLogIDs) ||
		len(persisted.Places[1].ExpenseIDs) != 0 || len(persisted.Places[1].ServiceLogIDs) != 0 {
		t.Fatalf("persisted server links = %+v, %v", persisted, err)
	}
	resolved, err := car.SaveSavedPlaces(ctx, []domain.SavedPlace{first, *merged.Conflicts[0].Local}, persisted.Places, true)
	if err != nil || len(resolved.Conflicts) != 0 || len(resolved.Places) != 2 ||
		len(resolved.Places[0].ExpenseIDs) != 0 || len(resolved.Places[0].ServiceLogIDs) != 0 ||
		!slices.Equal(resolved.Places[1].ExpenseIDs, clientPin.ExpenseIDs) ||
		!slices.Equal(resolved.Places[1].ServiceLogIDs, clientPin.ServiceLogIDs) {
		t.Fatalf("resolved links = %+v, %v", resolved, err)
	}
}

func TestSavedPlacesPreserveLegacyDuplicateLinks(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	car := provisionTestCar(t, openStoreForCarTest(t), 101)
	first := savedPlaceFixture("11111111-1111-4111-8111-111111111111", "First")
	second := savedPlaceFixture("22222222-2222-4222-8222-222222222222", "Second")
	third := savedPlaceFixture("33333333-3333-4333-8333-333333333333", "Third")
	third.ExpenseIDs, third.ServiceLogIDs = nil, nil
	legacy, err := json.Marshal([]domain.SavedPlace{first, second, third})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := car.DB.ExecContext(ctx, `INSERT INTO saved_places (user_id, car_id, places_json, updated_at)
		VALUES (?, ?, ?, ?)`, car.mobileActor(), car.scope.CarID, string(legacy), "2026-11-01T00:00:00Z"); err != nil {
		t.Fatal(err)
	}
	for _, merge := range []bool{false, true} {
		base, err := car.SavedPlaces(ctx)
		if err != nil {
			t.Fatal(err)
		}
		edited := slices.Clone(base.Places)
		edited[2].Favorite = !edited[2].Favorite
		saved, err := car.SaveSavedPlaces(ctx, edited, base.Places, merge)
		if err != nil || len(saved.Conflicts) != 0 || len(saved.Places) != 3 ||
			saved.Places[2].Favorite != edited[2].Favorite ||
			!slices.Equal(saved.Places[0].ExpenseIDs, first.ExpenseIDs) ||
			!slices.Equal(saved.Places[1].ExpenseIDs, second.ExpenseIDs) ||
			!slices.Equal(saved.Places[0].ServiceLogIDs, first.ServiceLogIDs) ||
			!slices.Equal(saved.Places[1].ServiceLogIDs, second.ServiceLogIDs) {
			t.Fatalf("save unrelated pin (merge=%t): %+v, %v", merge, saved, err)
		}
		proposed := slices.Clone(saved.Places)
		proposed[2].ExpenseIDs = first.ExpenseIDs
		_, err = car.SaveSavedPlaces(ctx, proposed, saved.Places, merge)
		var validation *domain.ValidationError
		if !errors.As(err, &validation) || validation.Field != "places" {
			t.Fatalf("add a third pin to a legacy link (merge=%t): %v", merge, err)
		}
	}
}
