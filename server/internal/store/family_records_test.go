package store

import (
	"errors"
	"testing"

	"checkin/server/internal/domain"
)

func grantTestEditor(t *testing.T, db *Store, scope domain.CarScope) *CarStore {
	t.Helper()
	migrationExec(t, db, `INSERT INTO car_members(owner_user_id,car_id,member_user_id,created_at) VALUES(?,?,?,?)`, scope.UserID, scope.CarID, scope.ActorID, domain.Timestamp())
	return db.ForCar(scope)
}

func TestFamilyRecordLinks(t *testing.T) {
	t.Parallel()
	for _, kind := range []string{"maintenance", "issue", "reminder", "attachment"} {
		t.Run(kind, func(t *testing.T) {
			db := openStoreForCarTest(t)
			owner := provisionTestCar(t, db, 101)
			scope := owner.scope
			scope.Role, scope.ActorID = string(domain.RoleEditor), provisionTestCar(t, db, 102).scope.UserID
			editor := grantTestEditor(t, db, scope)
			own := WithActor(t.Context(), scope.UserID)
			ctx := WithActor(t.Context(), scope.ActorID)
			const day = "2026-12-01"
			item, err := editor.CreateMaintenance(ctx, domain.MaintenanceItem{Kind: domain.MaintenanceService, Title: "Масло", DueDate: new(day), IntervalMonths: new(int64(12))}, day)
			if err != nil {
				t.Fatal(err)
			}
			extra, err := editor.CreateIssue(ctx, domain.CarIssue{Title: "Проверка", Severity: domain.SeverityMedium, ReportedDate: day})
			if err != nil {
				t.Fatal(err)
			}
			if err := editor.DeleteIssue(ctx, extra.ID); err != nil {
				t.Fatalf("delete own unlinked issue: %v", err)
			}
			remove := func() error { return editor.DeleteMaintenance(ctx, item.ID) }
			switch kind {
			case "maintenance", "issue":
				link := SaveEstimateInput{Text: "Работы", MaintenanceItemID: &item.ID}
				if kind == "issue" {
					issue, err := editor.CreateIssue(ctx, domain.CarIssue{Title: "Течь", Severity: domain.SeverityMedium, ReportedDate: day})
					if err != nil {
						t.Fatal(err)
					}
					link.MaintenanceItemID, link.IssueID = nil, &issue.ID
					remove = func() error { return editor.DeleteIssue(ctx, issue.ID) }
				}
				if _, _, err := owner.SaveEstimate(own, link, "owner"); err != nil {
					t.Fatal(err)
				}
				if err := remove(); !errors.Is(err, ErrRecordForbidden) {
					t.Fatalf("delete: %v", err)
				}
				estimates, err := owner.Estimates(own)
				if err != nil || len(estimates) != 1 {
					t.Fatalf("estimates: %v %v", estimates, err)
				}
				got := estimates[0].MaintenanceItemID
				want := link.MaintenanceItemID
				if kind == "issue" {
					got, want = estimates[0].IssueID, link.IssueID
				}
				if got == nil || *got != *want {
					t.Fatal("owner estimate lost link")
				}
			case "reminder":
				version := domain.MaintenanceVersion(item)
				if err := owner.SnoozeReminder(own, item.ID, version, "2026-12-04"); err != nil {
					t.Fatal(err)
				}
				if err := editor.SnoozeReminder(ctx, item.ID, version, "2026-12-05"); !errors.Is(err, ErrRecordForbidden) {
					t.Fatalf("replace reminder: %v", err)
				}
				if err := remove(); !errors.Is(err, ErrRecordForbidden) {
					t.Fatalf("delete reminder: %v", err)
				}
				var date string
				if err := db.DB.QueryRow("SELECT remind_on FROM reminder_snoozes WHERE maintenance_item_id=?", item.ID).Scan(&date); err != nil || date != "2026-12-04" {
					t.Fatalf("reminder changed: %s %v", date, err)
				}
			case "attachment":
				e, _, err := editor.CreateExpenseWithTemplate(ctx, domain.Expense{Category: domain.Fuel, Amount: 10000, Date: day, Source: domain.Manual}, "", nil)
				if err != nil {
					t.Fatal(err)
				}
				file, err := owner.CreateAttachment(own, domain.Attachment{ExpenseID: &e.ID, FilePath: "owner.jpg", ContentType: "image/jpeg", SizeBytes: 30})
				if err != nil {
					t.Fatal(err)
				}
				if _, err := editor.DeleteAttachment(ctx, file.ID); !errors.Is(err, ErrRecordForbidden) {
					t.Fatalf("delete file: %v", err)
				}
				if _, err := editor.DeleteExpenseWithAttachments(ctx, e.ID); !errors.Is(err, ErrRecordForbidden) {
					t.Fatalf("delete expense: %v", err)
				}
				if _, err := owner.Attachment(own, file.ID); err != nil {
					t.Fatal(err)
				}
				if _, err := owner.DeleteExpenseWithAttachments(own, e.ID); err != nil {
					t.Fatal(err)
				}
			}
			if err := db.RemoveFamilyMember(own, scope.UserID, scope.ActorID, scope.CarID); err != nil {
				t.Fatal(err)
			}
			if err := remove(); !errors.Is(err, ErrNotFound) {
				t.Fatalf("stale editor: %v", err)
			}
			if err := owner.DeleteMaintenance(own, item.ID); err != nil {
				t.Fatal(err)
			}
		})
	}
}
