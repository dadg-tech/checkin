package store

import (
	"errors"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestCarCheatSheetStore(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	owner := provisionTestCar(t, db, 7301)

	empty, err := owner.CarCheatSheet(ctx)
	if err != nil || empty.UpdatedAt != nil || empty.Fluids.EngineOil != "" {
		t.Fatalf("empty cheat sheet = %+v, err = %v", empty, err)
	}

	input := domain.CarCheatSheet{
		Fluids:  domain.CarCheatSheetFluids{EngineOil: "  5W-30  "},
		Wheels:  domain.CarCheatSheetWheels{PressureFront: " 2.4 "},
		Battery: domain.CarCheatSheetBattery{CCA: " 680 ", Type: " agm "},
	}
	saved, err := owner.SaveCarCheatSheet(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	if saved.Fluids.EngineOil != "5W-30" || saved.Wheels.PressureFront != "2.4" ||
		saved.Battery.CCA != "680" || saved.Battery.Type != "agm" || saved.UpdatedAt == nil {
		t.Fatalf("saved cheat sheet = %+v", saved)
	}
	if _, err := time.Parse(time.RFC3339, *saved.UpdatedAt); err != nil {
		t.Fatalf("updatedAt %q is not RFC3339: %v", *saved.UpdatedAt, err)
	}
	var raw string
	if err := db.DB.QueryRowContext(ctx, `SELECT data_json FROM car_cheat_sheets WHERE car_id = ?`, owner.scope.CarID).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(raw, "updatedAt") {
		t.Fatalf("data_json contains updatedAt: %s", raw)
	}

	loaded, err := owner.CarCheatSheet(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if loaded.Fluids.EngineOil != "5W-30" || loaded.Wheels.PressureFront != "2.4" ||
		loaded.Battery.CCA != "680" || loaded.Battery.Type != "agm" ||
		loaded.UpdatedAt == nil || *loaded.UpdatedAt != *saved.UpdatedAt {
		t.Fatalf("loaded cheat sheet = %+v", loaded)
	}

	update := saved
	update.Fluids.EngineOil = "0W-20"
	update.Battery.Type = "efb"
	updated, err := owner.SaveCarCheatSheet(ctx, update)
	if err != nil {
		t.Fatal(err)
	}
	if updated.Fluids.EngineOil != "0W-20" || updated.Battery.Type != "efb" || updated.UpdatedAt == nil {
		t.Fatalf("updated cheat sheet = %+v", updated)
	}
	loaded, err = owner.CarCheatSheet(ctx)
	if err != nil || loaded.Fluids.EngineOil != "0W-20" || loaded.Battery.Type != "efb" {
		t.Fatalf("reloaded updated cheat sheet = %+v, err = %v", loaded, err)
	}
	if count := migrationValue[int](t, db, `SELECT COUNT(*) FROM car_cheat_sheets`); count != 1 {
		t.Fatalf("cheat sheet rows = %d, want 1", count)
	}

	invalid := saved
	invalid.Fluids.EngineOil = strings.Repeat("x", 121)
	if _, err := owner.SaveCarCheatSheet(ctx, invalid); validationFieldOf(err) != "fluids.engineOil" {
		t.Fatalf("invalid cheat sheet error = %v", err)
	}
	loaded, err = owner.CarCheatSheet(ctx)
	if err != nil || loaded.Fluids.EngineOil != "0W-20" {
		t.Fatalf("failed save changed cheat sheet = %+v, err = %v", loaded, err)
	}

	editorScope := owner.scope
	editorScope.Role, editorScope.ActorID = string(domain.RoleEditor), provisionTestCar(t, db, 7302).scope.UserID
	editorCR := grantTestEditor(t, db, editorScope)
	editorCtx := WithActor(ctx, editorScope.ActorID)
	if _, err := editorCR.SaveCarCheatSheet(editorCtx, saved); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("editor save error = %v", err)
	}
	if got, err := editorCR.CarCheatSheet(ctx); err != nil || got.Fluids.EngineOil != "0W-20" {
		t.Fatalf("editor read = %+v, err = %v", got, err)
	}

	foreign := db.ForCar(domain.CarScope{UserID: editorScope.UserID, CarID: owner.scope.CarID + 999})
	if _, err := foreign.CarCheatSheet(ctx); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign read error = %v", err)
	}
	if _, err := foreign.SaveCarCheatSheet(ctx, saved); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign save error = %v", err)
	}

	if _, err := db.DB.ExecContext(ctx, `UPDATE cars SET archived_at = ? WHERE id = ?`, domain.Timestamp(), owner.scope.CarID); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.SaveCarCheatSheet(ctx, saved); !errors.Is(err, ErrNotFound) {
		t.Fatalf("archived save error = %v", err)
	}
}

func validationFieldOf(err error) string {
	var validation *domain.ValidationError
	if errors.As(err, &validation) {
		return validation.Field
	}
	return ""
}
