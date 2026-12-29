package store

import (
	"errors"
	"testing"

	"checkin/server/internal/domain"
)

func TestCarMediaUsageCountsAllStoredMedia(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	owner := provisionTestCar(t, db, 910)
	carID := owner.scope.CarID
	expenseID := migrationValue[int64](t, db, `
		INSERT INTO expenses(car_id, entry_date, category, amount_kopecks, created_at, updated_at)
		VALUES (?, '2026-12-01', 'service', 1000, '', '') RETURNING id`, carID)
	migrationExec(t, db, `
		INSERT INTO attachments(car_id, expense_id, file_path, original_name, content_type, size_bytes, created_at)
		VALUES (?, ?, 'users/1/cars/1/attachments/a.jpg', 'a.jpg', 'image/jpeg', 100, '')`,
		carID, expenseID)
	migrationExec(t, db, `
		INSERT INTO attachments(car_id, expense_id, file_path, original_name, content_type, size_bytes, created_at, deleted_at)
		VALUES (?, ?, 'users/1/cars/1/attachments/deleted.jpg', 'd.jpg', 'image/jpeg', 999, '', '2026-12-02')`,
		carID, expenseID)
	symptomID := migrationValue[int64](t, db, `
		INSERT INTO symptoms(car_id, recorded_date, note, file_path, content_type, file_digest, file_size_bytes) VALUES (?, '2026-12-01', 'note', 'users/1/cars/1/symptoms/primary.jpg', 'image/jpeg', ?, 400) RETURNING id`, carID, make([]byte, 32))
	migrationExec(t, db, `
		INSERT INTO symptom_attachments(car_id, symptom_id, media_kind, file_path, content_type, file_digest, size_bytes, created_at)
		VALUES (?, ?, 'photo', 'users/1/cars/1/symptoms/s.jpg', 'image/jpeg', ?, 200, '')`,
		carID, symptomID, make([]byte, 32))
	caseID := migrationValue[int64](t, db, `
		INSERT INTO incident_cases(car_id, user_id, incident_date, incident_type, title, claim_status, checklist_json, created_at, updated_at)
		VALUES (?, ?, '2026-12-01', 'other', 'x', 'draft', '[]', '', '') RETURNING id`, carID, owner.scope.UserID)
	migrationExec(t, db, `
		INSERT INTO incident_case_files(case_id, car_id, file_path, original_name, mime_type, size_bytes, created_at)
		VALUES (?, ?, 'users/1/cars/1/attachments/i.jpg', 'i.jpg', 'image/jpeg', 300, '')`, caseID, carID)
	migrationExec(t, db, `UPDATE cars SET photo_path = 'users/1/cars/1/car-cover', photo_size_bytes = 500 WHERE id = ?`, carID)

	usage, err := owner.CarMediaUsage(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if usage.Bytes != 1500 || usage.Files != 5 {
		t.Fatalf("usage = %+v", usage)
	}
}

func TestMediaQuotaSerializesAttachmentWritesAndAllowsReplay(t *testing.T) {
	t.Setenv("CHECKIN_MAX_CAR_MEDIA_FILES", "1")
	t.Setenv("CHECKIN_MAX_CAR_MEDIA_BYTES", "0")
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 911)
	ctx := WithActor(t.Context(), car.scope.UserID)
	expense, _, err := car.CreateExpenseWithTemplate(ctx,
		domain.Expense{Date: "2026-12-01", Category: domain.Wash, Amount: 1000}, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	file := domain.Attachment{ExpenseID: &expense.ID, FilePath: "receipt.pdf", ContentType: "application/pdf", SizeBytes: 50}
	type result struct {
		key     string
		file    domain.Attachment
		created bool
		err     error
	}
	results := make(chan result, 2)
	for _, key := range []string{"first", "second"} {
		go func() {
			saved, created, err := car.SaveAttachment(ctx, file, key, []byte{1})
			results <- result{key, saved, created, err}
		}()
	}
	successes, rejected := 0, 0
	for range 2 {
		got := <-results
		switch {
		case got.err == nil && got.created:
			successes++
			replayed, created, err := car.SaveAttachment(ctx, file, got.key, []byte{1})
			if err != nil || created || replayed.ID != got.file.ID {
				t.Fatalf("replay at quota = %+v, %t, %v", replayed, created, err)
			}
		case errors.Is(got.err, ErrMediaQuotaExceeded):
			rejected++
		default:
			t.Fatalf("upload = %+v", got)
		}
	}
	if successes != 1 || rejected != 1 {
		t.Fatalf("successful uploads = %d, quota rejections = %d", successes, rejected)
	}
}
