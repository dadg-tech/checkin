package httpapi_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/telemetry"
)

type dtcDraftListResponse struct {
	Items []domain.DTCDraft `json:"items"`
}

type dtcDraftMutationResponse struct {
	Draft   domain.DTCDraft `json:"draft"`
	Symptom *domain.Symptom `json:"symptom"`
}

type telemetryConnectorListResponse struct {
	Items []domain.TelemetryConnector `json:"items"`
}

type telemetryConnectorSyncResponse struct {
	Connector domain.TelemetryConnector `json:"connector"`
	Fetched   int                       `json:"fetched"`
	Created   int                       `json:"created"`
}

func telemetryTestKey() string {
	return base64.StdEncoding.EncodeToString([]byte("0123456789abcdef0123456789abcdef"))
}

type fakeTelemetryConnector struct {
	mu                sync.Mutex
	provider          string
	requireCredential string
	events            []domain.TelemetryEvent
	err               error
	calls             int
	lastCredentials   telemetry.Credentials
}

func (f *fakeTelemetryConnector) Provider() string { return f.provider }

func (f *fakeTelemetryConnector) Fetch(_ context.Context, credentials telemetry.Credentials) ([]domain.TelemetryEvent, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls++
	copied := telemetry.Credentials{}
	for key, value := range credentials {
		copied[key] = value
	}
	f.lastCredentials = copied
	if f.requireCredential != "" && credentials[f.requireCredential] == "" {
		return nil, telemetry.ErrUnconfigured
	}
	if f.err != nil {
		return nil, f.err
	}
	return append([]domain.TelemetryEvent(nil), f.events...), nil
}

func (f *fakeTelemetryConnector) set(events []domain.TelemetryEvent, err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.events = events
	f.err = err
}

func TestDTCDraftHTTPPromoteDismissAndIsolation(t *testing.T) {
	cfg := httpapi.Config{DataDir: t.TempDir(), TelemetryCredentialsKey: telemetryTestKey()}
	fixture := openGarageWithConfig(t, devConfig(), cfg)
	api := fixture.handler
	alice, bob := loginAs(t, api, 9511), loginAs(t, api, 9512)
	carID := listCars(t, api, alice)[0].ID
	aliceCar, bobCar := carPath(carID), carPath(listCars(t, api, bob)[0].ID)
	path := aliceCar + "/dtc-drafts"

	requireStatus(t, request(api, "GET", path, "", nil), http.StatusUnauthorized)
	body := `{"source":"obd2","observedAt":"2026-12-20T09:30:00Z","dtcCodes":["p0171","c0035"],"externalId":"dtc-1"}`
	requireStatus(t, request(api, "POST", aliceCar+"/telemetry", body, alice), http.StatusCreated)
	listed := response[dtcDraftListResponse](t, request(api, "GET", path, "", alice), http.StatusOK)
	if len(listed.Items) != 2 {
		t.Fatalf("drafts = %+v", listed.Items)
	}
	drafts := map[string]domain.DTCDraft{}
	for _, draft := range listed.Items {
		drafts[draft.DTCCode] = draft
	}
	p0171 := drafts["P0171"]
	if p0171.Status != domain.DTCDraftOpen || p0171.Severity != domain.SeverityHigh || !strings.Contains(p0171.Title, "P0171") {
		t.Fatalf("P0171 draft = %+v", p0171)
	}
	if foreign := response[dtcDraftListResponse](t, request(api, "GET", bobCar+"/dtc-drafts", "", bob), http.StatusOK); len(foreign.Items) != 0 {
		t.Fatalf("foreign drafts = %+v", foreign.Items)
	}
	requireStatus(t, request(api, "GET", path, "", bob), http.StatusNotFound)
	requireErrorCode(t, request(api, "POST", fmt.Sprintf("%s/dtc-drafts/%d/promote", bobCar, p0171.ID), "", bob),
		http.StatusNotFound, "not_found", "")
	requireErrorCode(t, request(api, "POST", fmt.Sprintf("%s/dtc-drafts/%d/promote", aliceCar, p0171.ID), "", bob),
		http.StatusNotFound, "not_found", "")

	promotePath := fmt.Sprintf("%s/dtc-drafts/%d/promote", aliceCar, p0171.ID)
	first := response[dtcDraftMutationResponse](t, request(api, "POST", promotePath, "", alice), http.StatusCreated)
	if first.Symptom == nil || first.Draft.Status != domain.DTCDraftPromoted || first.Draft.SymptomID == nil ||
		*first.Draft.SymptomID != first.Symptom.ID || first.Symptom.Note != p0171.Title {
		t.Fatalf("first promote = %+v", first)
	}
	symptomID := first.Symptom.ID
	replay := response[dtcDraftMutationResponse](t, request(api, "POST", promotePath, "", alice), http.StatusOK)
	if replay.Symptom == nil || replay.Symptom.ID != symptomID || replay.Draft.SymptomID == nil || *replay.Draft.SymptomID != symptomID {
		t.Fatalf("promote replay = %+v", replay)
	}
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/symptoms/%d", aliceCar, symptomID), "", alice), http.StatusNoContent)
	afterDelete := response[dtcDraftMutationResponse](t, request(api, "POST", promotePath, "", alice), http.StatusOK)
	if afterDelete.Symptom != nil || afterDelete.Draft.Status != domain.DTCDraftPromoted || afterDelete.Draft.SymptomID != nil {
		t.Fatalf("promote after symptom deletion = %+v", afterDelete)
	}
	var symptomCount int
	if err := fixture.db.Database().QueryRowContext(t.Context(), `SELECT COUNT(*) FROM symptoms WHERE car_id = ?`, carID).Scan(&symptomCount); err != nil || symptomCount != 0 {
		t.Fatalf("replacement symptom count = %d, %v", symptomCount, err)
	}
	requireErrorCode(t, request(api, "POST", fmt.Sprintf("%s/dtc-drafts/%d/dismiss", aliceCar, p0171.ID), "", alice),
		http.StatusConflict, "dtc_draft_promoted", "")

	c0035 := drafts["C0035"]
	dismissPath := fmt.Sprintf("%s/dtc-drafts/%d/dismiss", aliceCar, c0035.ID)
	dismissed := response[dtcDraftMutationResponse](t, request(api, "POST", dismissPath, "", alice), http.StatusOK)
	if dismissed.Draft.Status != domain.DTCDraftDismissed {
		t.Fatalf("dismiss = %+v", dismissed)
	}
	again := response[dtcDraftMutationResponse](t, request(api, "POST", dismissPath, "", alice), http.StatusOK)
	if again.Draft.Status != domain.DTCDraftDismissed {
		t.Fatalf("dismiss replay = %+v", again)
	}
	requireErrorCode(t, request(api, "POST", fmt.Sprintf("%s/dtc-drafts/%d/promote", aliceCar, c0035.ID), "", alice),
		http.StatusConflict, "dtc_draft_dismissed", "")

	// Family editors can read drafts but draft mutations are owner-only.
	grantCarEditor(t, fixture, carID, 9511, 9513)
	editor := loginAs(t, api, 9513)
	editorBody := `{"source":"obd2","observedAt":"2026-12-20T10:30:00Z","dtcCodes":["P0300"],"externalId":"dtc-editor"}`
	requireStatus(t, request(api, "POST", aliceCar+"/telemetry", editorBody, editor), http.StatusCreated)
	editorDrafts := response[dtcDraftListResponse](t, request(api, "GET", path, "", editor), http.StatusOK)
	var p0300 domain.DTCDraft
	for _, draft := range editorDrafts.Items {
		if draft.DTCCode == "P0300" {
			p0300 = draft
		}
	}
	if p0300.ID == 0 {
		t.Fatalf("editor drafts = %+v", editorDrafts.Items)
	}
	requireErrorCode(t, request(api, "POST", fmt.Sprintf("%s/dtc-drafts/%d/promote", aliceCar, p0300.ID), "", editor),
		http.StatusForbidden, "forbidden", "")
	requireErrorCode(t, request(api, "POST", fmt.Sprintf("%s/dtc-drafts/%d/dismiss", aliceCar, p0300.ID), "", editor),
		http.StatusForbidden, "forbidden", "")
	promoted := response[dtcDraftMutationResponse](t,
		request(api, "POST", fmt.Sprintf("%s/dtc-drafts/%d/promote", aliceCar, p0300.ID), "", alice), http.StatusCreated)
	if promoted.Symptom == nil || promoted.Draft.Status != domain.DTCDraftPromoted || promoted.Symptom.ID == 0 {
		t.Fatalf("owner promote = %+v", promoted)
	}
}

func TestTelemetryConnectorHTTPCRUDSyncAndIsolation(t *testing.T) {
	observedAt := time.Date(2026, 12, 20, 9, 30, 0, 0, time.UTC)
	successEvents := []domain.TelemetryEvent{{
		Source: domain.TelemetryStarLine, ObservedAt: observedAt, OdometerKm: new(int64(1500)),
		BatteryV: new(12.6), FuelPct: new(60.0), SocPct: new(80.0), SohPct: new(96.0),
		DTCCodes: []string{"P0300"}, ExternalID: "starline-evt-1",
	}}
	starline := &fakeTelemetryConnector{provider: "starline", requireCredential: "device_id", events: successEvents}
	pandora := &fakeTelemetryConnector{provider: "pandora", requireCredential: "token"}
	cfg := httpapi.Config{
		DataDir: t.TempDir(), TelemetryCredentialsKey: telemetryTestKey(),
		TelemetryRegistry: telemetry.NewRegistry(starline, pandora),
	}
	fixture := openGarageWithConfig(t, devConfig(), cfg)
	api := fixture.handler
	alice, bob := loginAs(t, api, 9521), loginAs(t, api, 9522)
	aliceCar, bobCar := carPath(listCars(t, api, alice)[0].ID), carPath(listCars(t, api, bob)[0].ID)
	connectorsPath := aliceCar + "/telemetry-connectors"

	requireStatus(t, request(api, "GET", connectorsPath, "", nil), http.StatusUnauthorized)
	createBody, err := json.Marshal(map[string]any{
		"provider": "starline",
		"credentials": map[string]string{
			"device_id": "dev-1", "login": "user", "password": "secret", "base_url": "https://bridge.example.com",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	createdResponse := request(api, "POST", connectorsPath, string(createBody), alice)
	connector := response[domain.TelemetryConnector](t, createdResponse, http.StatusCreated)
	if connector.ID <= 0 || connector.Provider != domain.TelemetryConnectorStarLine || connector.Label != "starline" ||
		!connector.Enabled || !connector.HasCredentials || connector.LastSyncAt != nil {
		t.Fatalf("created connector = %+v", connector)
	}
	if body := createdResponse.Body.String(); strings.Contains(body, "secret") || strings.Contains(body, "config_encrypted") {
		t.Fatalf("response leaked credentials: %s", body)
	}
	var encrypted string
	if err := fixture.db.Database().QueryRowContext(t.Context(), `SELECT config_encrypted FROM telemetry_connectors WHERE id = ?`, connector.ID).Scan(&encrypted); err != nil {
		t.Fatal(err)
	}
	if encrypted == "" || strings.Contains(encrypted, "secret") || !strings.HasPrefix(encrypted, "v1.") {
		t.Fatalf("stored config_encrypted = %q", encrypted)
	}

	listed := response[telemetryConnectorListResponse](t, request(api, "GET", connectorsPath, "", alice), http.StatusOK)
	if len(listed.Items) != 1 || listed.Items[0].ID != connector.ID {
		t.Fatalf("list = %+v", listed.Items)
	}
	if foreign := response[telemetryConnectorListResponse](t, request(api, "GET", bobCar+"/telemetry-connectors", "", bob), http.StatusOK); len(foreign.Items) != 0 {
		t.Fatalf("foreign connectors = %+v", foreign.Items)
	}
	requireStatus(t, request(api, "GET", connectorsPath, "", bob), http.StatusNotFound)
	requireErrorCode(t, request(api, "POST", fmt.Sprintf("%s/%d/sync", bobCar+"/telemetry-connectors", connector.ID), "", bob),
		http.StatusNotFound, "not_found", "")
	requireErrorCode(t, request(api, "DELETE", fmt.Sprintf("%s/%d", bobCar+"/telemetry-connectors", connector.ID), "", bob),
		http.StatusNotFound, "not_found", "")

	syncPath := fmt.Sprintf("%s/%d/sync", connectorsPath, connector.ID)
	synced := response[telemetryConnectorSyncResponse](t, request(api, "POST", syncPath, "", alice), http.StatusOK)
	if synced.Fetched != 1 || synced.Created != 1 || synced.Connector.LastSyncAt == nil || synced.Connector.LastError != "" {
		t.Fatalf("sync = %+v", synced)
	}
	starline.mu.Lock()
	gotCredentials := starline.lastCredentials
	calls := starline.calls
	starline.mu.Unlock()
	if calls != 1 || gotCredentials["password"] != "secret" || gotCredentials["device_id"] != "dev-1" {
		t.Fatalf("decrypted credentials passed to adapter = %+v calls=%d", gotCredentials, calls)
	}
	latest := response[domain.StoredTelemetryEvent](t, request(api, "GET", aliceCar+"/telemetry/latest", "", alice), http.StatusOK)
	if latest.Source != domain.TelemetryStarLine || latest.OdometerKm == nil || *latest.OdometerKm != 1500 ||
		latest.BatteryV == nil || *latest.BatteryV != 12.6 || latest.SocPct == nil || *latest.SocPct != 80 ||
		latest.SohPct == nil || *latest.SohPct != 96 || len(latest.DTCCodes) != 1 || latest.DTCCodes[0] != "P0300" {
		t.Fatalf("latest after sync = %+v", latest)
	}
	drafts := response[dtcDraftListResponse](t, request(api, "GET", aliceCar+"/dtc-drafts", "", alice), http.StatusOK)
	foundP0300 := false
	for _, draft := range drafts.Items {
		if draft.DTCCode == "P0300" {
			foundP0300 = true
		}
	}
	if !foundP0300 {
		t.Fatalf("DTC drafts after sync = %+v", drafts.Items)
	}
	replayed := response[telemetryConnectorSyncResponse](t, request(api, "POST", syncPath, "", alice), http.StatusOK)
	if replayed.Fetched != 1 || replayed.Created != 0 {
		t.Fatalf("sync replay = %+v", replayed)
	}
	latestAgain := response[domain.StoredTelemetryEvent](t, request(api, "GET", aliceCar+"/telemetry/latest", "", alice), http.StatusOK)
	if latestAgain.ID != latest.ID {
		t.Fatalf("sync replay created event: %+v vs %+v", latestAgain, latest)
	}

	// Invalid provider odometer keeps domain validation authoritative.
	starline.set([]domain.TelemetryEvent{{
		Source: domain.TelemetryStarLine, ObservedAt: observedAt, OdometerKm: new(int64(-1)), ExternalID: "bad-odometer",
	}}, nil)
	requireErrorCode(t, request(api, "POST", syncPath, "", alice), http.StatusBadRequest, "validation_error", "odometerKm")
	afterValidation := response[telemetryConnectorListResponse](t, request(api, "GET", connectorsPath, "", alice), http.StatusOK)
	if len(afterValidation.Items) != 1 || afterValidation.Items[0].LastError == "" ||
		afterValidation.Items[0].LastSyncAt == nil || replayed.Connector.LastSyncAt == nil ||
		*afterValidation.Items[0].LastSyncAt != *replayed.Connector.LastSyncAt {
		t.Fatalf("connector after validation failure = %+v", afterValidation.Items)
	}

	starline.set(nil, telemetry.ErrFetchFailed)
	requireErrorCode(t, request(api, "POST", syncPath, "", alice), http.StatusBadGateway, "telemetry_unavailable", "")

	// Missing provider credentials fail gracefully and record the connector error.
	unconfiguredBody := `{"provider":"pandora","label":"Pandora","credentials":{"device_id":"dev-2"}}`
	unconfigured := response[domain.TelemetryConnector](t, request(api, "POST", connectorsPath, unconfiguredBody, alice), http.StatusCreated)
	requireErrorCode(t, request(api, "POST", fmt.Sprintf("%s/%d/sync", connectorsPath, unconfigured.ID), "", alice),
		http.StatusBadRequest, "validation_error", "credentials")
	afterUnconfigured := response[telemetryConnectorListResponse](t, request(api, "GET", connectorsPath, "", alice), http.StatusOK)
	if len(afterUnconfigured.Items) != 2 {
		t.Fatalf("connectors after unconfigured = %+v", afterUnconfigured.Items)
	}
	for _, item := range afterUnconfigured.Items {
		if item.ID == unconfigured.ID && (item.LastError == "" || item.LastSyncAt != nil) {
			t.Fatalf("unconfigured connector = %+v", item)
		}
	}
	noCreds := response[domain.TelemetryConnector](t, request(api, "POST", connectorsPath,
		`{"provider":"wican","label":"WiCAN"}`, alice), http.StatusCreated)
	if noCreds.HasCredentials || noCreds.Label != "WiCAN" {
		t.Fatalf("no-credential connector = %+v", noCreds)
	}
	requireErrorCode(t, request(api, "POST", fmt.Sprintf("%s/%d/sync", connectorsPath, noCreds.ID), "", alice),
		http.StatusBadRequest, "validation_error", "provider")
	requireErrorCode(t, request(api, "POST", connectorsPath, `{"provider":"unknown","label":"X"}`, alice),
		http.StatusBadRequest, "validation_error", "provider")

	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d", connectorsPath, connector.ID), "", alice), http.StatusNoContent)
	requireErrorCode(t, request(api, "DELETE", fmt.Sprintf("%s/%d", connectorsPath, connector.ID), "", alice),
		http.StatusNotFound, "not_found", "")
	requireErrorCode(t, request(api, "POST", syncPath, "", alice), http.StatusNotFound, "not_found", "")
}

func TestTelemetryConnectorRejectsUnsafeBridgeEndpoint(t *testing.T) {
	cfg := httpapi.Config{DataDir: t.TempDir(), TelemetryCredentialsKey: telemetryTestKey()}
	api := openGarageWithConfig(t, devConfig(), cfg).handler
	alice := loginAs(t, api, 9541)
	connectorsPath := carPath(listCars(t, api, alice)[0].ID) + "/telemetry-connectors"

	for _, tc := range []struct {
		name        string
		credentials map[string]string
	}{
		{"plain-http", map[string]string{"device_id": "d", "token": "t", "base_url": "http://127.0.0.1:9"}},
		{"loopback", map[string]string{"device_id": "d", "token": "t", "base_url": "https://127.0.0.1"}},
		{"link-local", map[string]string{"device_id": "d", "token": "t", "base_url": "https://169.254.169.254"}},
		{"private", map[string]string{"device_id": "d", "token": "t", "base_url": "https://10.0.0.5"}},
		{"missing-bridge", map[string]string{"device_id": "d", "token": "t"}},
	} {
		body, err := json.Marshal(map[string]any{"provider": "starline", "credentials": tc.credentials})
		if err != nil {
			t.Fatal(err)
		}
		connector := response[domain.TelemetryConnector](t, request(api, "POST", connectorsPath, string(body), alice), http.StatusCreated)
		requireErrorCode(t, request(api, "POST", fmt.Sprintf("%s/%d/sync", connectorsPath, connector.ID), "", alice),
			http.StatusBadRequest, "validation_error", "credentials")
		listed := response[telemetryConnectorListResponse](t, request(api, "GET", connectorsPath, "", alice), http.StatusOK)
		found := false
		for _, item := range listed.Items {
			if item.ID == connector.ID {
				found = item.LastError != "" && item.LastSyncAt == nil
			}
		}
		if !found {
			t.Fatalf("%s connector after rejected sync = %+v", tc.name, listed.Items)
		}
	}
}

func TestTelemetryConnectorWithoutEncryptionKey(t *testing.T) {
	t.Setenv("TELEMETRY_CREDENTIALS_KEY", "")
	dir := t.TempDir()
	api := openGarageWithConfig(t, devConfig(), httpapi.Config{DataDir: dir}).handler
	alice := loginAs(t, api, 9531)
	connectorsPath := carPath(listCars(t, api, alice)[0].ID) + "/telemetry-connectors"
	requireErrorCode(t, request(api, "POST", connectorsPath,
		`{"provider":"starline","label":"Star","credentials":{"device_id":"d","token":"t"}}`, alice),
		http.StatusServiceUnavailable, "telemetry_unavailable", "")
	connector := response[domain.TelemetryConnector](t, request(api, "POST", connectorsPath,
		`{"provider":"starline","label":"Empty"}`, alice), http.StatusCreated)
	if connector.HasCredentials {
		t.Fatalf("connector without key stored credentials: %+v", connector)
	}
	listed := response[telemetryConnectorListResponse](t, request(api, "GET", connectorsPath, "", alice), http.StatusOK)
	if len(listed.Items) != 1 {
		t.Fatalf("list without key = %+v", listed.Items)
	}
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d", connectorsPath, connector.ID), "", alice), http.StatusNoContent)
}
