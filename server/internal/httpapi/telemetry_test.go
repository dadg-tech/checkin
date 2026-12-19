package httpapi_test

import (
	"fmt"
	"net/http"
	"strings"
	"testing"

	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/store"
)

func TestTelemetryRoutes(t *testing.T) {
	dir := t.TempDir()
	base := openGarage(t, dir, devConfig(), "")
	invites, err := store.NewInvitations(base.db, ownerID, "garage_bot")
	if err != nil {
		t.Fatal(err)
	}
	identity := auth.New(base.db, auth.Config{DevBypass: true, Invitations: invites})
	t.Cleanup(identity.Close)
	api := httpapi.New(base.db, identity, httpapi.Config{DataDir: dir, Invitations: invites})
	owner := loginAs(t, api, 501)
	editor := loginAs(t, api, 502)
	foreign := loginAs(t, api, 503)
	id := listCars(t, api, owner)[0].ID
	car := carPath(id)
	path := car + "/telemetry"
	ingest := "/api/v1/telemetry/ingest"

	body := `{"source":"obd2","observedAt":"2026-08-12T18:00:00+03:00","odometerKm":800,"dtcCodes":[" p0171 "],"externalId":"event-1"}`
	aliasBody := fmt.Sprintf(`{"carId":%d,%s`, id, body[1:])
	requireStatus(t, request(api, "POST", ingest, aliasBody, nil), http.StatusUnauthorized)
	requireStatus(t, request(api, "POST", ingest, aliasBody, foreign), http.StatusNotFound)
	requireStatus(t, request(api, "GET", path+"/latest", "", foreign), http.StatusNotFound)

	if empty := response[*domain.StoredTelemetryEvent](t, request(api, "GET", path+"/latest", "", owner), 200); empty != nil {
		t.Fatalf("latest before any events = %+v", empty)
	}
	requireErrorCode(t, request(api, "POST", path, strings.Replace(body, "800", "-1", 1), owner),
		http.StatusBadRequest, "validation_error", "odometerKm")

	invite := issueFamily(t, api, owner, id, "telemetry")
	code := invite.URL[strings.LastIndex(invite.URL, "fam_")+4:]
	requireStatus(t, request(api, "POST", "/api/v1/family/redeem", `{"code":"`+code+`"}`, editor), http.StatusNoContent)

	event := response[domain.StoredTelemetryEvent](t, request(api, "POST", path, body, editor), 201)
	if event.CreatedBy == nil || event.CreatedBy.ID != response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", editor), 200).User.ID || event.DTCCodes[0] != "P0171" {
		t.Fatalf("event = %+v", event)
	}
	requireStatus(t, request(api, "POST", ingest, aliasBody, owner), http.StatusBadRequest)
	replay := response[domain.StoredTelemetryEvent](t, request(api, "POST", ingest, aliasBody, editor), 200)
	latest := response[domain.StoredTelemetryEvent](t, request(api, "GET", path+"/latest", "", editor), 200)
	if replay.ID != event.ID || latest.ID != event.ID || replay.CreatedBy == nil || replay.CreatedBy.ID != event.CreatedBy.ID {
		t.Fatalf("replay = %+v; latest = %+v", replay, latest)
	}
	response[domain.StoredTelemetryEvent](t, request(api, "POST", ingest, strings.Replace(aliasBody, "event-1", "event-2", 1), editor), 201)
}

func TestSessionFeaturesAndDisabledRoutes(t *testing.T) {
	flags := httpapi.ModuleFeatures{}
	api := openGarageWithConfig(t, devConfig(), httpapi.Config{DataDir: t.TempDir(), Features: &flags}).handler
	session := response[struct {
		Features *httpapi.ModuleFeatures `json:"features"`
	}](t, request(api, "GET", "/api/v1/auth/session", "", nil), 200)
	if session.Features == nil || *session.Features != flags {
		t.Fatalf("session features = %+v", session.Features)
	}
	cookie := devLogin(t, api)
	car := carPath(listCars(t, api, cookie)[0].ID)
	for _, path := range []string{"/api/v1/club/poll", "/api/v1/club/services", "/api/v1/bmw-covers", car + "/bmw-club", car + "/pilot"} {
		requireStatus(t, request(api, "GET", path, "", cookie), http.StatusNotFound)
	}
}
