package store

import (
	"errors"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestRecallChecksStore(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	owner := provisionTestCar(t, db, 31101)
	other := provisionTestCar(t, db, 31102)
	editorScope := owner.scope
	editorScope.Role, editorScope.ActorID = string(domain.RoleEditor), other.scope.UserID
	editor := grantTestEditor(t, db, editorScope)

	const ownerCampaign, editorCampaign = "us-test-owner", "us-test-editor"
	saved, err := owner.SaveRecallCheck(ctx, ownerCampaign, domain.RecallPlanned)
	if err != nil || saved.CreatedBy == nil || saved.CreatedBy.ID != owner.scope.UserID {
		t.Fatalf("owner save: %+v, %v", saved, err)
	}
	if _, err := time.Parse(time.RFC3339, saved.CheckedAt); err != nil {
		t.Fatal(err)
	}
	if _, err := other.SaveRecallCheck(ctx, ownerCampaign, domain.RecallNotAffected); err != nil {
		t.Fatal(err)
	}
	if _, err := editor.SaveRecallCheck(ctx, ownerCampaign, domain.RecallCompleted); !errors.Is(err, ErrRecordForbidden) {
		t.Fatalf("editor updated owner's check: %v", err)
	}
	if err := editor.DeleteRecallCheck(ctx, ownerCampaign); !errors.Is(err, ErrRecordForbidden) {
		t.Fatalf("editor deleted owner's check: %v", err)
	}
	for _, status := range []domain.RecallCheckStatus{domain.RecallPlanned, domain.RecallCompleted} {
		saved, err := editor.SaveRecallCheck(ctx, editorCampaign, status)
		if err != nil || saved.Status != status || saved.CreatedBy == nil || saved.CreatedBy.ID != editorScope.ActorID {
			t.Fatalf("editor save: %+v, %v", saved, err)
		}
	}
	saved, err = owner.SaveRecallCheck(ctx, editorCampaign, domain.RecallNotAffected)
	if err != nil || saved.CreatedBy == nil || saved.CreatedBy.ID != editorScope.ActorID {
		t.Fatalf("owner update must preserve editor authorship: %+v, %v", saved, err)
	}
	checks, err := editor.RecallChecks(ctx)
	if err != nil || len(checks) != 2 || checks[0].Status != domain.RecallNotAffected || checks[1].Status != domain.RecallPlanned {
		t.Fatalf("editor list: %+v, %v", checks, err)
	}
	if err := editor.DeleteRecallCheck(ctx, editorCampaign); err != nil {
		t.Fatal(err)
	}
	if err := owner.DeleteRecallCheck(ctx, ownerCampaign); err != nil {
		t.Fatal(err)
	}
	checks, err = other.RecallChecks(ctx)
	if err != nil || len(checks) != 1 || checks[0].CampaignID != ownerCampaign || checks[0].Status != domain.RecallNotAffected {
		t.Fatalf("other car list: %+v, %v", checks, err)
	}
	migrationExec(t, db, "UPDATE car_members SET revoked_at = ? WHERE car_id = ?", domain.Timestamp(), owner.scope.CarID)
	if _, err := editor.RecallChecks(ctx); !errors.Is(err, ErrNotFound) {
		t.Fatalf("revoked editor read: %v", err)
	}
	if _, err := editor.SaveRecallCheck(ctx, editorCampaign, domain.RecallPlanned); !errors.Is(err, ErrNotFound) {
		t.Fatalf("revoked editor write: %v", err)
	}
}

func TestRecallChecksDeletionReferences(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	owner := provisionTestCar(t, db, 31104)
	family := provisionTestCar(t, db, 31105)
	editorScope := owner.scope
	editorScope.Role, editorScope.ActorID = string(domain.RoleEditor), family.scope.UserID
	editor := grantTestEditor(t, db, editorScope)

	if _, err := editor.SaveRecallCheck(ctx, "test-campaign", domain.RecallCompleted); err != nil {
		t.Fatal(err)
	}
	migrationExec(t, db, "DELETE FROM users WHERE id = ?", family.scope.UserID)
	checks, err := owner.RecallChecks(ctx)
	if err != nil || len(checks) != 1 || checks[0].CreatedBy != nil {
		t.Fatalf("deleted family author's check: %+v, %v", checks, err)
	}
	migrationExec(t, db, "DELETE FROM cars WHERE id = ?", owner.scope.CarID)
	if count := migrationValue[int](t, db, "SELECT count(*) FROM car_recall_checks"); count != 0 {
		t.Fatalf("checks left after car deletion: %d", count)
	}
}
