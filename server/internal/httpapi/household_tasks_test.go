package httpapi_test

import (
	"fmt"
	"net/http"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func TestFamilyMaintenanceAssignmentRoleMatrix(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "test_garage_bot")
	api := garage.handler
	owner := loginAs(t, api, 6550)
	ownerID := memberID(t, garage.db, 6550)
	carID := listCars(t, api, owner)[0].ID
	path := carPath(carID)
	body := `{"kind":"service","title":"Household task","dueDate":"2027-01-01"}`
	task := response[domain.MaintenanceItem](t, request(api, "POST", path+"/maintenance", body, owner), http.StatusCreated)
	taskPath := fmt.Sprintf("%s/maintenance/%d", path, task.ID)
	assign := func(id domain.UserID) string { return fmt.Sprintf(`{"assignedUserId":%d}`, id) }
	roles := []struct {
		role                          domain.AccessRole
		chat                          int64
		canRecord, canFuel, canManage bool
	}{
		{domain.RoleOwner, 6550, true, true, true},
		{domain.RoleEditor, 6551, true, true, false},
		{domain.RoleFuelOnly, 6552, false, true, false},
		{domain.RoleViewer, 6553, false, false, false},
	}
	viewerID := domain.UserID(0)
	for _, entry := range roles[1:] {
		invite, _, err := garage.db.CreateFamilyInviteRole(t.Context(), ownerID, carID, "matrix:"+string(entry.role), string(entry.role))
		if err != nil {
			t.Fatal(err)
		}
		user, err := garage.db.AdmitGarageMember(t.Context(), entry.chat, "Household "+string(entry.role), inviteCode(t, invite))
		if err != nil {
			t.Fatal(err)
		}
		if entry.role == domain.RoleViewer {
			viewerID = user.ID
		}
	}

	assigned := response[domain.MaintenanceItem](t, request(api, "PATCH", taskPath, assign(viewerID), owner), http.StatusOK)
	if assigned.AssignedUserID == nil || *assigned.AssignedUserID != viewerID ||
		assigned.AssignedUserName == nil || *assigned.AssignedUserName != "Household viewer" {
		t.Fatalf("assignment response = %+v", assigned)
	}
	status := func(allowed bool, success int) int {
		if allowed {
			return success
		}
		return http.StatusForbidden
	}
	for _, entry := range roles {
		t.Run(string(entry.role), func(t *testing.T) {
			cookie := owner
			if entry.role != domain.RoleOwner {
				cookie = loginAs(t, api, entry.chat)
			}
			var option domain.CarOption
			for _, item := range listCars(t, api, cookie) {
				if item.ID == carID {
					option = item
				}
			}
			if option.AccessRole != entry.role || option.WritesAllowed != entry.canFuel {
				t.Fatalf("car access = %+v", option)
			}
			plan := response[domain.MaintenanceOverview](t, request(api, "GET", path+"/maintenance", "", cookie), http.StatusOK)
			if len(plan.Items) != 1 || plan.Items[0].AssignedUserID == nil || *plan.Items[0].AssignedUserID != viewerID ||
				plan.Items[0].AssignedUserName == nil || *plan.Items[0].AssignedUserName != "Household viewer" || len(plan.Assignees) != 4 {
				t.Fatalf("plan = %+v", plan)
			}
			requireStatus(t, request(api, "PATCH", taskPath, assign(viewerID), cookie), status(entry.canRecord, http.StatusOK))
			requireStatus(t, request(api, "POST", path+"/expenses", `{"category":"fuel","amountKopecks":6000,"date":"2026-12-01"}`,
				cookie, "Idempotency-Key", "family-matrix-"+string(entry.role)), status(entry.canFuel, http.StatusCreated))
			requireStatus(t, request(api, "PATCH", path, `{"name":"Household car"}`, cookie), status(entry.canManage, http.StatusOK))
			requireStatus(t, request(api, "GET", path+"/saved-places", "", cookie), http.StatusOK)
			if entry.role == domain.RoleViewer {
				requireStatus(t, request(api, "PUT", path+"/saved-places", `{"places":[]}`, cookie), http.StatusForbidden)
				requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/family/members/%d", path, viewerID), "", cookie), http.StatusForbidden)
			}
		})
	}
	editor := loginAs(t, api, 6551)
	requireStatus(t, request(api, "PATCH", taskPath, `{"title":"Other author's task","assignedUserId":null}`, editor), http.StatusForbidden)
	_ = loginAs(t, api, 6554)
	outsider := memberID(t, garage.db, 6554)
	requireErrorCode(t, request(api, "PATCH", taskPath, assign(outsider), owner), http.StatusBadRequest, "validation_error", "assignedUserId")
	requireErrorCode(t, request(api, "POST", path+"/maintenance", `{"kind":"service","title":"Invalid","dueDate":"2027-01-01","assignedUserId":-1}`, owner),
		http.StatusBadRequest, "validation_error", "assignedUserId")
	requireStatus(t, request(api, "PATCH", taskPath, assign(ownerID), editor), http.StatusOK)
	unassigned := response[domain.MaintenanceItem](t, request(api, "PATCH", taskPath, `{"assignedUserId":null}`, editor), http.StatusOK)
	if unassigned.AssignedUserID != nil || unassigned.AssignedUserName != nil {
		t.Fatalf("unassigned = %+v", unassigned)
	}
	requireStatus(t, request(api, "PATCH", taskPath, assign(viewerID), editor), http.StatusOK)
	memberPath := fmt.Sprintf("%s/family/members/%d", path, viewerID)
	requireStatus(t, request(api, "POST", taskPath+"/complete", `{}`, editor), http.StatusForbidden)
	requireStatus(t, request(api, "PATCH", memberPath, `{"role":"fuel_only"}`, editor), http.StatusForbidden)
	requireStatus(t, request(api, "PATCH", memberPath, `{"role":"fuel_only"}`, owner), http.StatusNoContent)
	statusBody := response[store.FamilyStatus](t, request(api, "GET", "/api/v1/family", "", owner), http.StatusOK)
	for _, member := range statusBody.Members {
		if member.UserID == viewerID && member.Role != "fuel_only" {
			t.Fatalf("role change = %+v", member)
		}
	}
	requireStatus(t, request(api, "DELETE", memberPath, "", owner), http.StatusNoContent)
	plan := response[domain.MaintenanceOverview](t, request(api, "GET", path+"/maintenance", "", owner), http.StatusOK)
	if len(plan.Assignees) != 3 || plan.Items[0].AssignedUserID != nil || plan.Items[0].AssignedUserName != nil {
		t.Fatalf("plan after revocation = %+v", plan)
	}
	requireErrorCode(t, request(api, "PATCH", taskPath, assign(viewerID), owner), http.StatusBadRequest, "validation_error", "assignedUserId")
}

func TestAssignedMaintenanceCompletionRoles(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "test_garage_bot")
	api := garage.handler
	owner := loginAs(t, api, 6560)
	ownerID := memberID(t, garage.db, 6560)
	carID := listCars(t, api, owner)[0].ID
	path := carPath(carID)
	for i, tc := range []struct {
		role    domain.AccessRole
		allowed bool
	}{{domain.RoleEditor, true}, {domain.RoleFuelOnly, false}, {domain.RoleViewer, false}} {
		t.Run(string(tc.role), func(t *testing.T) {
			chat := int64(6561 + i)
			invite, _, err := garage.db.CreateFamilyInviteRole(t.Context(), ownerID, carID, "complete:"+string(tc.role), string(tc.role))
			if err != nil {
				t.Fatal(err)
			}
			member, err := garage.db.AdmitGarageMember(t.Context(), chat, "Member", inviteCode(t, invite))
			if err != nil {
				t.Fatal(err)
			}
			cookie := loginAs(t, api, chat)
			task := response[domain.MaintenanceItem](t, request(api, "POST", path+"/maintenance",
				fmt.Sprintf(`{"kind":"document","title":"Assigned","dueDate":"2027-01-01","assignedUserId":%d}`, member.ID), owner), http.StatusCreated)
			// An owner's snooze must not block the assignee.
			if _, err := garage.db.DB.ExecContext(t.Context(), `INSERT INTO reminder_snoozes
				(car_id, maintenance_item_id, item_updated_at, remind_on, created_by_user_id) VALUES (?, ?, ?, '2026-12-30', ?)`,
				carID, task.ID, task.UpdatedAt, ownerID); err != nil {
				t.Fatal(err)
			}
			taskPath := fmt.Sprintf("%s/maintenance/%d", path, task.ID)
			requireStatus(t, request(api, "PATCH", taskPath, `{"title":"Renamed"}`, cookie), http.StatusForbidden)
			requireStatus(t, request(api, "POST", taskPath+"/postpone", `{"dueDate":"2027-02-01"}`, cookie), http.StatusForbidden)
			requireStatus(t, request(api, "DELETE", taskPath, "", cookie), http.StatusForbidden)

			complete := func(key string) int {
				return request(api, "POST", taskPath+"/complete", `{}`, cookie, "Idempotency-Key", key).Code
			}
			first, replay := http.StatusForbidden, http.StatusForbidden
			if tc.allowed {
				first, replay = http.StatusCreated, http.StatusOK
			}
			if got := complete("assigned-complete"); got != first {
				t.Fatalf("complete = %d, want %d", got, first)
			}
			if got := complete("assigned-complete"); got != replay {
				t.Fatalf("replay = %d, want %d", got, replay)
			}
			var logs int
			if err := garage.db.DB.QueryRowContext(t.Context(), `SELECT COUNT(*) FROM service_logs
				WHERE car_id = ? AND maintenance_item_id = ? AND created_by_user_id = ?`, carID, task.ID, member.ID).Scan(&logs); err != nil {
				t.Fatal(err)
			}
			if want := map[bool]int{true: 1}[tc.allowed]; logs != want {
				t.Fatalf("logs = %d, want %d", logs, want)
			}
		})
	}
}
