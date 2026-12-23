package store

import (
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestStoLinkLifecycleAndProjection(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	ctx := t.Context()
	owner := provisionTestCar(t, db, 1001)
	other := provisionTestCar(t, db, 1002)
	selectedPart := newRecordUUID()
	migrationExec(t, db, `
		UPDATE cars SET name = 'BMW А123ВС77', spec = 'G20 wba12345678901234',
			vin = 'WBA12345678901234', plate = 'А123ВС77', odometer_km = 42000 WHERE id = 1;
		INSERT INTO symptoms (id, car_id, recorded_date, odometer_km, note, file_path, content_type) VALUES
			(1, 1, '2026-12-01', 41000, 'Стук А123ВС77 за 8 000 ₽', 'users/1/cars/1/symptoms/noise.jpg', 'image/jpeg'),
			(2, 1, '2026-12-02', 42000, 'Чужой секрет', NULL, NULL),
			(3, 2, '2026-12-02', 42000, 'Другая машина', NULL, NULL);
		INSERT INTO expenses (id, car_id, entry_date, category, amount_kopecks, comment, created_at, updated_at) VALUES
			(1, 1, '2026-11-01', 'service', 991234, 'очень личный комментарий', '2026-11-01', '2026-11-01');
		INSERT INTO service_logs (id, car_id, kind, title, done_date, odometer_km, amount_kopecks, comment, expense_id, created_at, updated_at) VALUES
			(10, 1, 'repair', 'Замена опоры А123ВС77', '2026-11-01', 40000, 991234, 'секретный комментарий', 1, '2026-11-01', '2026-11-01'),
			(11, 1, 'service', 'Несвязанная работа', '2026-10-01', 39000, 555555, 'секрет', NULL, '2026-10-01', '2026-10-01'),
			(12, 1, 'document', 'Документ', '2026-10-01', NULL, NULL, '', NULL, '2026-10-01', '2026-10-01');
		INSERT INTO installed_parts (car_id, id, service_log_id, zone, name, name_key, sku, amount_kopecks, purchase_url, manufacturer) VALUES
			(1, '11111111-1111-4111-8111-111111111111', 10, 'engine', 'Опора', 'опора', 'SKU-10', 123456, 'https://private.example/part', 'Бренд');
		INSERT INTO retrofit_projects (id, car_id, title, status, budget_kopecks, notes, items) VALUES
			(20, 1, 'Адаптивная подвеска', 'in_progress', 777777, 'личная заметка проекта',
			 '[{"kind":"part","title":"Амортизатор","sku":"AM-1","plannedKopecks":456789,"done":true},{"kind":"work","title":"Монтаж","sku":"","plannedKopecks":null,"done":false}]'),
			(21, 1, 'Лишний проект', 'planned', NULL, '', '[]');
		INSERT INTO part_candidates (car_id, id, zone, name, name_key, side, axle, manufacturer, sku, purchase_url, saved_at) VALUES
			(1, ?, 'brakes', 'Колодки', 'колодки', 'left', 'front', 'ATE', 'P-1', 'https://shop.example/private', '2026-12-01'),
			(1, ?, 'engine', 'Лишняя деталь', 'лишняя деталь', '', '', '', 'P-2', '', '2026-12-01');
	`, selectedPart, newRecordUUID())

	var editScope domain.CarScope
	editScope = domain.CarScope{CarID: owner.scope.CarID, UserID: owner.scope.UserID, ActorID: other.scope.UserID, Role: string(domain.RoleEditor)}
	editor := db.ForCar(editScope)
	if _, err := editor.StoLinkState(ctx); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("editor read state: %v", err)
	}
	if _, err := editor.CreateStoLink(ctx, StoLinkInput{SymptomIDs: []int64{1}, ExpiresInDays: 7}); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("editor created link: %v", err)
	}
	if err := editor.RevokeStoLink(ctx); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("editor revoked link: %v", err)
	}

	input := StoLinkInput{
		SymptomIDs: []int64{1}, RepairIDs: []int64{10}, RetrofitIDs: []int64{20},
		PartIDs: []string{selectedPart}, ExpiresInDays: 7,
	}
	for name, bad := range map[string]StoLinkInput{
		"empty":        {ExpiresInDays: 7},
		"days":         {SymptomIDs: []int64{1}, ExpiresInDays: 31},
		"duplicate":    {SymptomIDs: []int64{1, 1}, ExpiresInDays: 1},
		"foreign":      {SymptomIDs: []int64{3}, ExpiresInDays: 1},
		"wrong repair": {RepairIDs: []int64{12}, ExpiresInDays: 1},
	} {
		if _, err := owner.CreateStoLink(ctx, bad); err == nil {
			t.Errorf("%s selection accepted", name)
		}
	}
	// A non-existent part ID is also rejected instead of silently omitted.
	if _, err := owner.CreateStoLink(ctx, StoLinkInput{
		SymptomIDs: []int64{1}, PartIDs: []string{newRecordUUID()}, ExpiresInDays: 7,
	}); err == nil {
		t.Fatal("missing part accepted")
	}

	link, err := owner.CreateStoLink(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	if len(link.Token) != 43 || link.ExpiresAt == "" {
		t.Fatalf("bad link: %+v", link)
	}
	state, err := owner.StoLinkState(ctx)
	if err != nil || !state.Active || state.ExpiresAt == nil || *state.ExpiresAt != link.ExpiresAt {
		t.Fatalf("active state: %+v %v", state, err)
	}
	if otherState, err := other.StoLinkState(ctx); err != nil || otherState.Active {
		t.Fatalf("other car state: %+v %v", otherState, err)
	}

	d, err := db.StoDossier(ctx, link.Token)
	if err != nil {
		t.Fatal(err)
	}
	projection := fmt.Sprintf("%+v", d)
	for _, forbidden := range []string{
		"Чужой секрет", "Несвязанная работа", "Лишний проект", "Лишняя деталь",
		"очень личный комментарий", "секретный комментарий", "личная заметка проекта",
		"991234", "555555", "123456", "777777", "456789", "private.example", "shop.example",
		"WBA12345678901234", "А123ВС77",
	} {
		if strings.Contains(projection, forbidden) {
			t.Fatalf("found private %q in workshop projection: %s", forbidden, projection)
		}
	}
	if d.MaskedVIN != "WBA••••••••••1234" || len(d.Symptoms) != 1 || d.Symptoms[0].ContentType != "image/jpeg" ||
		len(d.Repairs) != 1 || len(d.Repairs[0].Parts) != 1 || len(d.Retrofits) != 1 || len(d.Retrofits[0].Items) != 2 ||
		len(d.Parts) != 1 || d.Parts[0].SKU != "P-1" || d.Retrofits[0].Title == "" {
		t.Fatalf("projection missing selected data: %s", projection)
	}
	for _, label := range []string{"Стук", "Замена опоры", "Опора", "Адаптивная подвеска", "Амортизатор", "Колодки"} {
		if !strings.Contains(projection, label) {
			t.Fatalf("projection missing %q: %s", label, projection)
		}
	}

	path, contentType, err := db.StoMedia(ctx, link.Token, 1)
	if err != nil || path != "users/1/cars/1/symptoms/noise.jpg" || contentType != "image/jpeg" {
		t.Fatalf("selected media: %q %q %v", path, contentType, err)
	}
	for _, id := range []int64{2, 3} {
		if _, _, err := db.StoMedia(ctx, link.Token, id); !errors.Is(err, ErrNotFound) {
			t.Fatalf("unselected media %d: %v", id, err)
		}
	}

	rotated, err := owner.CreateStoLink(ctx, StoLinkInput{SymptomIDs: []int64{1}, ExpiresInDays: 1})
	if err != nil || rotated.Token == link.Token {
		t.Fatalf("rotate: %+v %v", rotated, err)
	}
	if _, err := db.StoDossier(ctx, link.Token); !errors.Is(err, ErrNotFound) {
		t.Fatalf("replaced token still valid: %v", err)
	}
	if _, _, err := db.StoMedia(ctx, link.Token, 1); !errors.Is(err, ErrNotFound) {
		t.Fatalf("replaced token media still valid: %v", err)
	}
	migrationExec(t, db, "UPDATE sto_shares SET created_at = ?, expires_at = ? WHERE car_id = ?", time.Now().Unix()-100, time.Now().Unix()-1, owner.scope.CarID)
	if state, err := owner.StoLinkState(ctx); err != nil || state.Active {
		t.Fatalf("expired state: %+v %v", state, err)
	}
	if _, err := db.StoDossier(ctx, rotated.Token); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expired link: %v", err)
	}
	if err := owner.RevokeStoLink(ctx); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := owner.RevokeStoLink(ctx); err != nil {
			t.Fatal(err)
		}
	}

	fresh, err := owner.CreateStoLink(ctx, StoLinkInput{SymptomIDs: []int64{1}, ExpiresInDays: 7})
	if err != nil || fresh.Token == rotated.Token {
		t.Fatalf("fresh: %+v %v", fresh, err)
	}
	if err := db.ArchiveCar(ctx, owner.scope.UserID, owner.scope.CarID); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.CreateStoLink(ctx, StoLinkInput{SymptomIDs: []int64{1}, ExpiresInDays: 7}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("archived create: %v", err)
	}
	migrationExec(t, db, "UPDATE cars SET archived_at = NULL WHERE id = ?", owner.scope.CarID)
	if _, err := db.StoDossier(ctx, fresh.Token); !errors.Is(err, ErrNotFound) {
		t.Fatalf("link revived after unarchive: %v", err)
	}
	for _, token := range []string{"", strings.Repeat("x", 43), "short"} {
		if _, err := db.StoDossier(ctx, token); !errors.Is(err, ErrNotFound) {
			t.Fatalf("bad token %q: %v", token, err)
		}
	}
}
