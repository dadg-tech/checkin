package store

import (
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestTelemetryMigrationUpDown(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 131)
	if _, err := provider.DownTo(ctx, 131); err != nil {
		t.Fatal(err)
	}
	car := migrationCar(t, db, 101)
	tableList := func() []string {
		t.Helper()
		tables, err := listBaseTables(ctx, db.DB, db.Dialect())
		if err != nil {
			t.Fatal(err)
		}
		return tables
	}
	if slices.Contains(tableList(), "telemetry_connectors") || slices.Contains(tableList(), "dtc_symptom_drafts") {
		t.Fatal("new tables existed before migration 132")
	}
	if _, err := provider.UpTo(ctx, 132); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	tables := tableList()
	if !slices.Contains(tables, "telemetry_connectors") || !slices.Contains(tables, "dtc_symptom_drafts") {
		t.Fatalf("tables after up = %v", tables)
	}
	migrationExec(t, db, `INSERT INTO car_telemetry_events (car_id, source, observed_at, odometer_km, soc_pct, soh_pct, dtc_codes, external_id, created_at)
		VALUES (?, 'obd2', '2026-12-20T09:30:00.000000000Z', 1000, 81.5, 97.2, '["P0171"]', 'legacy-event', '2026-12-20T09:30:00Z')`, car.scope.CarID)
	migrationExec(t, db, `INSERT INTO telemetry_connectors (car_id, provider, label, config_encrypted, enabled, last_error, created_at, updated_at)
		VALUES (?, 'starline', 'Main', 'v1:secret', 1, '', '2026-12-20T09:30:00Z', '2026-12-20T09:30:00Z')`, car.scope.CarID)
	migrationExec(t, db, `INSERT INTO symptoms (car_id, recorded_date, note)
		VALUES (?, '2026-12-20', 'Шум')`, car.scope.CarID)
	symptomID := migrationValue[int64](t, db, `SELECT id FROM symptoms WHERE car_id = ? ORDER BY id DESC LIMIT 1`, car.scope.CarID)
	migrationExec(t, db, `INSERT INTO dtc_symptom_drafts (car_id, dtc_code, title, severity, status, symptom_id, first_seen_at, last_seen_at)
		VALUES (?, 'P0171', 'Бедная смесь', 'high', 'promoted', ?, '2026-12-20T09:30:00.000000000Z', '2026-12-20T09:30:00.000000000Z')`, car.scope.CarID, symptomID)
	var soc, soh *float64
	if err := db.DB.QueryRowContext(ctx, `SELECT soc_pct, soh_pct FROM car_telemetry_events WHERE car_id = ? AND external_id = 'legacy-event'`, car.scope.CarID).Scan(&soc, &soh); err != nil {
		t.Fatal(err)
	}
	if soc == nil || *soc != 81.5 || soh == nil || *soh != 97.2 {
		t.Fatalf("soc/soh after up = %v, %v", soc, soh)
	}

	if _, err := provider.DownTo(ctx, 131); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	tables = tableList()
	if slices.Contains(tables, "telemetry_connectors") || slices.Contains(tables, "dtc_symptom_drafts") {
		t.Fatalf("tables after down = %v", tables)
	}
	if count := migrationValue[int](t, db, `SELECT COUNT(*) FROM car_telemetry_events WHERE car_id = ?`, car.scope.CarID); count != 1 {
		t.Fatalf("telemetry events preserved after down = %d", count)
	}
	var probe any
	if err := db.DB.QueryRowContext(ctx, `SELECT soc_pct FROM car_telemetry_events LIMIT 1`).Scan(&probe); err == nil {
		t.Fatal("soc_pct column survived down migration")
	}

	if _, err := provider.UpTo(ctx, 132); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if _, err := db.ForCar(car.scope).DTCDrafts(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ForCar(car.scope).TelemetryConnectors(ctx); err != nil {
		t.Fatal(err)
	}
}

func TestDTCDraftDedupPromoteAndIsolation(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	s := provisionTestCar(t, db, 123456789)
	t1 := time.Date(2026, 12, 20, 9, 0, 0, 0, time.UTC)
	event := domain.TelemetryEvent{
		Source: domain.TelemetryOBD2, ObservedAt: t1, ExternalID: "evt-1",
		SocPct: new(75.0), SohPct: new(98.0),
		DTCCodes: []string{"p0171", "P0171", "C0035"},
	}
	stored, created, err := s.IngestTelemetry(ctx, event)
	if err != nil || !created {
		t.Fatalf("ingest = %+v, %v, %v", stored, created, err)
	}
	if stored.SocPct == nil || *stored.SocPct != 75 || stored.SohPct == nil || *stored.SohPct != 98 {
		t.Fatalf("stored soc/soh = %+v", stored)
	}
	drafts, err := s.DTCDrafts(ctx)
	if err != nil || len(drafts) != 2 {
		t.Fatalf("drafts = %+v, %v", drafts, err)
	}
	byCode := map[string]domain.DTCDraft{}
	for _, draft := range drafts {
		byCode[draft.DTCCode] = draft
	}
	p0171 := byCode["P0171"]
	if p0171.Severity != domain.SeverityHigh || p0171.Status != domain.DTCDraftOpen ||
		!strings.Contains(p0171.Title, "P0171") || !p0171.FirstSeenAt.Equal(t1) || !p0171.LastSeenAt.Equal(t1) {
		t.Fatalf("P0171 draft = %+v", p0171)
	}

	t2 := t1.Add(3 * time.Hour)
	if _, created, err := s.IngestTelemetry(ctx, domain.TelemetryEvent{
		Source: domain.TelemetryWiCAN, ObservedAt: t2, ExternalID: "evt-2",
		DTCCodes: []string{"P0171", "B1000", "P0999"},
	}); err != nil || !created {
		t.Fatalf("second ingest created=%v err=%v", created, err)
	}
	drafts, err = s.DTCDrafts(ctx)
	if err != nil || len(drafts) != 4 {
		t.Fatalf("drafts after second ingest = %+v, %v", drafts, err)
	}
	byCode = map[string]domain.DTCDraft{}
	for _, draft := range drafts {
		byCode[draft.DTCCode] = draft
	}
	p0171 = byCode["P0171"]
	if !p0171.FirstSeenAt.Equal(t1) || !p0171.LastSeenAt.Equal(t2) {
		t.Fatalf("deduplicated P0171 = %+v", p0171)
	}
	if byCode["P0999"].Severity != domain.SeverityMedium || byCode["P0999"].Status != domain.DTCDraftOpen {
		t.Fatalf("unknown DTC draft = %+v", byCode["P0999"])
	}

	promoted, symptom, created, err := s.PromoteDTCDraft(ctx, p0171.ID)
	if err != nil || !created || symptom == nil || promoted.Status != domain.DTCDraftPromoted ||
		promoted.SymptomID == nil || *promoted.SymptomID != symptom.ID || symptom.Note != p0171.Title {
		t.Fatalf("promote = %+v, %+v, %v, %v", promoted, symptom, created, err)
	}
	symptomID := symptom.ID
	replayed, symptomAgain, created, err := s.PromoteDTCDraft(ctx, p0171.ID)
	if err != nil || created || symptomAgain == nil || replayed.SymptomID == nil || *replayed.SymptomID != symptomID || symptomAgain.ID != symptomID {
		t.Fatalf("promote replay = %+v, %+v, %v, %v", replayed, symptomAgain, created, err)
	}
	symptoms, err := s.Symptoms(ctx)
	if err != nil || len(symptoms) != 1 {
		t.Fatalf("symptoms after promote replay = %+v, %v", symptoms, err)
	}
	if _, err := s.DeleteSymptom(ctx, symptomID); err != nil {
		t.Fatal(err)
	}
	deletedReplay, deletedSymptom, created, err := s.PromoteDTCDraft(ctx, p0171.ID)
	if err != nil || created || deletedSymptom != nil || deletedReplay.Status != domain.DTCDraftPromoted || deletedReplay.SymptomID != nil {
		t.Fatalf("promote after symptom deletion = %+v, %+v, %v, %v", deletedReplay, deletedSymptom, created, err)
	}
	if symptoms, err = s.Symptoms(ctx); err != nil || len(symptoms) != 0 {
		t.Fatalf("replacement symptom created = %+v, %v", symptoms, err)
	}
	if _, _, err := s.DismissDTCDraft(ctx, p0171.ID); !errors.Is(err, ErrDTCDraftPromoted) {
		t.Fatalf("dismiss promoted error = %v", err)
	}
	b1000 := byCode["B1000"]
	dismissed, changed, err := s.DismissDTCDraft(ctx, b1000.ID)
	if err != nil || !changed || dismissed.Status != domain.DTCDraftDismissed {
		t.Fatalf("dismiss = %+v, %v, %v", dismissed, changed, err)
	}
	if again, changed, err := s.DismissDTCDraft(ctx, b1000.ID); err != nil || changed || again.Status != domain.DTCDraftDismissed {
		t.Fatalf("dismiss replay = %+v, %v, %v", again, changed, err)
	}
	if _, _, _, err := s.PromoteDTCDraft(ctx, b1000.ID); !errors.Is(err, ErrDTCDraftDismissed) {
		t.Fatalf("promote dismissed error = %v", err)
	}

	other := provisionTestCar(t, db, 912345)
	if _, created, err := other.IngestTelemetry(ctx, domain.TelemetryEvent{
		Source: domain.TelemetryOBD2, ObservedAt: t1, ExternalID: "evt-1", DTCCodes: []string{"P0171"},
	}); err != nil || !created {
		t.Fatalf("other ingest = %v, %v", created, err)
	}
	otherDrafts, err := other.DTCDrafts(ctx)
	if err != nil || len(otherDrafts) != 1 || otherDrafts[0].ID == p0171.ID || otherDrafts[0].CarID != other.scope.CarID {
		t.Fatalf("other drafts = %+v, %v", otherDrafts, err)
	}
	if _, _, _, err := other.PromoteDTCDraft(ctx, p0171.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-car promote error = %v", err)
	}
	if _, _, _, err := other.PromoteDTCDraft(ctx, otherDrafts[0].ID); err != nil {
		t.Fatal(err)
	}
	if again, err := s.DTCDrafts(ctx); err != nil {
		t.Fatal(err)
	} else {
		for _, draft := range again {
			if draft.ID == p0171.ID && (draft.Status != domain.DTCDraftPromoted || draft.SymptomID != nil) {
				t.Fatalf("cross-car promotion mutated draft: %+v", draft)
			}
		}
	}
}

func TestTelemetryConnectorStoreAndIsolation(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	s := provisionTestCar(t, db, 123456789)
	input := domain.TelemetryConnectorInput{
		Provider: domain.TelemetryConnectorStarLine, Label: "  Основной  ",
		Credentials: map[string]string{"token": "secret"},
	}
	connector, err := s.CreateTelemetryConnector(ctx, input, "v1:ciphertext")
	if err != nil {
		t.Fatal(err)
	}
	if connector.ID <= 0 || connector.Provider != domain.TelemetryConnectorStarLine || connector.Label != "Основной" ||
		!connector.Enabled || !connector.HasCredentials || connector.LastSyncAt != nil || connector.LastError != "" {
		t.Fatalf("created connector = %+v", connector)
	}
	listed, err := s.TelemetryConnectors(ctx)
	if err != nil || len(listed) != 1 || listed[0].ID != connector.ID {
		t.Fatalf("listed = %+v, %v", listed, err)
	}
	got, config, err := s.TelemetryConnector(ctx, connector.ID)
	if err != nil || config != "v1:ciphertext" || got.ID != connector.ID {
		t.Fatalf("get = %+v, %q, %v", got, config, err)
	}
	stamp := "2026-12-20T10:00:00Z"
	synced, err := s.RecordTelemetryConnectorSync(ctx, connector.ID, &stamp, "")
	if err != nil || synced.LastSyncAt == nil || *synced.LastSyncAt != stamp || synced.LastError != "" {
		t.Fatalf("sync success = %+v, %v", synced, err)
	}
	failed, err := s.RecordTelemetryConnectorSync(ctx, connector.ID, nil, strings.Repeat("x", 600))
	if err != nil || failed.LastSyncAt == nil || *failed.LastSyncAt != stamp || len([]rune(failed.LastError)) != 500 {
		t.Fatalf("sync failure = %+v, %v", failed, err)
	}
	disabled := false
	off, err := s.CreateTelemetryConnector(ctx, domain.TelemetryConnectorInput{
		Provider: domain.TelemetryConnectorPandora, Enabled: &disabled,
	}, "")
	if err != nil || off.Enabled || off.HasCredentials || off.Label != "pandora" {
		t.Fatalf("disabled connector = %+v, %v", off, err)
	}
	var validation *domain.ValidationError
	if _, err := s.CreateTelemetryConnector(ctx, domain.TelemetryConnectorInput{Provider: "other"}, ""); !errors.As(err, &validation) || validation.Field != "provider" {
		t.Fatalf("invalid provider error = %v", err)
	}

	other := provisionTestCar(t, db, 912345)
	if items, err := other.TelemetryConnectors(ctx); err != nil || len(items) != 0 {
		t.Fatalf("other connectors = %+v, %v", items, err)
	}
	if _, _, err := other.TelemetryConnector(ctx, connector.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-car get error = %v", err)
	}
	if err := other.DeleteTelemetryConnector(ctx, connector.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-car delete error = %v", err)
	}
	if _, err := other.RecordTelemetryConnectorSync(ctx, connector.ID, &stamp, ""); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-car sync record error = %v", err)
	}

	if err := s.DeleteTelemetryConnector(ctx, connector.ID); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.TelemetryConnector(ctx, connector.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("get after delete error = %v", err)
	}
	if err := s.DeleteTelemetryConnector(ctx, connector.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("second delete error = %v", err)
	}
}
