package httpapi_test

import (
	"net/http"
	"testing"

	"checkin/server/internal/domain"
)

func TestRecallChecksHTTP(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	garage := openGarage(t, dir, devConfig(), "")
	owner := loginAs(t, garage.handler, 31111)
	editor := loginAs(t, garage.handler, 31112)
	other := loginAs(t, garage.handler, 31113)
	car := listCars(t, garage.handler, owner)[0]
	listPath := carPath(car.ID) + "/recall-checks"
	ownerPath, editorPath := listPath+"/owner-campaign", listPath+"/editor-campaign"
	const planned, completed = `{"status":"planned"}`, `{"status":"completed"}`

	requireStatus(t, request(garage.handler, "GET", listPath, "", nil), http.StatusUnauthorized)
	requireStatus(t, request(garage.handler, "GET", listPath, "", other), http.StatusNotFound)
	requireStatus(t, request(garage.handler, "PUT", ownerPath, planned, other), http.StatusNotFound)
	requireStatus(t, request(garage.handler, "DELETE", ownerPath, "", other), http.StatusNotFound)
	requireErrorCode(t, request(garage.handler, "PUT", ownerPath, `{"status":"unknown"}`, owner),
		http.StatusBadRequest, "validation_error", "status")
	requireErrorCode(t, request(garage.handler, "PUT", listPath+"/invalid%20id", planned, owner),
		http.StatusBadRequest, "validation_error", "campaignId")

	response[domain.CarRecallCheck](t, request(garage.handler, "PUT", ownerPath, planned, owner), http.StatusOK)
	grantCarEditor(t, garage, car.ID, 31111, 31112)
	requireStatus(t, request(garage.handler, "GET", listPath, "", editor), http.StatusOK)
	requireStatus(t, request(garage.handler, "PUT", ownerPath, completed, editor), http.StatusForbidden)
	requireStatus(t, request(garage.handler, "DELETE", ownerPath, "", editor), http.StatusForbidden)
	response[domain.CarRecallCheck](t, request(garage.handler, "PUT", editorPath, planned, editor), http.StatusOK)
	saved := response[domain.CarRecallCheck](t, request(garage.handler, "PUT", editorPath, completed, editor), http.StatusOK)
	if saved.CampaignID != "editor-campaign" || saved.Status != domain.RecallCompleted || saved.CreatedBy == nil {
		t.Fatalf("editor check = %+v", saved)
	}
	garage.close()
	garage = openGarage(t, dir, devConfig(), "")
	type checksResponse struct {
		Items []domain.CarRecallCheck `json:"items"`
	}
	loaded := response[checksResponse](t, request(garage.handler, "GET", listPath, "", editor), http.StatusOK)
	if len(loaded.Items) != 2 || loaded.Items[0].CheckedAt != saved.CheckedAt || loaded.Items[0].Status != domain.RecallCompleted {
		t.Fatalf("reopened checks = %+v", loaded)
	}
	requireStatus(t, request(garage.handler, "DELETE", editorPath, "", editor), http.StatusNoContent)
	requireStatus(t, request(garage.handler, "DELETE", editorPath, "", editor), http.StatusNoContent)
	requireStatus(t, request(garage.handler, "POST", carPath(car.ID)+"/archive", "", owner), http.StatusNoContent)
	requireStatus(t, request(garage.handler, "GET", listPath, "", owner), http.StatusOK)
	requireStatus(t, request(garage.handler, "PUT", ownerPath, completed, owner), http.StatusNotFound)
}
