package pilot

import (
	"context"
	"errors"
	"strings"
	"testing"
)

func TestNormalizeFuelCheckoutInit(t *testing.T) {
	t.Parallel()
	valid := FuelCheckoutInit{StationName: " Benzuber Sandbox ", FuelGrade: " АИ-95 ", AuthorizedMinor: 250000, VolumeML: 50000}
	if err := NormalizeFuelCheckoutInit(&valid, FuelCheckoutSandboxProvider); err != nil {
		t.Fatal(err)
	}
	if valid.Provider != FuelCheckoutSandboxProvider || valid.StationName != "Benzuber Sandbox" || valid.FuelGrade != "АИ-95" {
		t.Fatalf("normalized = %+v", valid)
	}
	for _, tc := range []struct {
		name  string
		input FuelCheckoutInit
	}{
		{"wrong provider", FuelCheckoutInit{Provider: "other", StationName: "A", FuelGrade: "95", AuthorizedMinor: 1, VolumeML: 1}},
		{"empty station", FuelCheckoutInit{StationName: " ", FuelGrade: "95", AuthorizedMinor: 1, VolumeML: 1}},
		{"control station", FuelCheckoutInit{StationName: "A\nB", FuelGrade: "95", AuthorizedMinor: 1, VolumeML: 1}},
		{"empty grade", FuelCheckoutInit{StationName: "A", FuelGrade: "", AuthorizedMinor: 1, VolumeML: 1}},
		{"zero hold", FuelCheckoutInit{StationName: "A", FuelGrade: "95", AuthorizedMinor: 0, VolumeML: 1}},
		{"negative hold", FuelCheckoutInit{StationName: "A", FuelGrade: "95", AuthorizedMinor: -1, VolumeML: 1}},
		{"zero volume", FuelCheckoutInit{StationName: "A", FuelGrade: "95", AuthorizedMinor: 1, VolumeML: 0}},
		{"huge volume", FuelCheckoutInit{StationName: "A", FuelGrade: "95", AuthorizedMinor: 1, VolumeML: 1_000_001}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			input := tc.input
			if err := NormalizeFuelCheckoutInit(&input, FuelCheckoutSandboxProvider); err == nil {
				t.Fatal("accepted invalid init")
			}
		})
	}
}

func TestNormalizeFuelCheckoutInitRuneLimits(t *testing.T) {
	t.Parallel()
	station := strings.Repeat("Ж", 120)
	grade := strings.Repeat("Я", 40)
	valid := FuelCheckoutInit{StationName: station, FuelGrade: grade, AuthorizedMinor: 250000, VolumeML: 50000}
	if err := NormalizeFuelCheckoutInit(&valid, FuelCheckoutSandboxProvider); err != nil {
		t.Fatalf("120-rune station and 40-rune grade = %v", err)
	}
	tooLongStation := valid
	tooLongStation.StationName = strings.Repeat("Ж", 121)
	if err := NormalizeFuelCheckoutInit(&tooLongStation, FuelCheckoutSandboxProvider); err == nil {
		t.Fatal("accepted 121-rune station")
	}
	tooLongGrade := valid
	tooLongGrade.FuelGrade = strings.Repeat("Я", 41)
	if err := NormalizeFuelCheckoutInit(&tooLongGrade, FuelCheckoutSandboxProvider); err == nil {
		t.Fatal("accepted 41-rune fuel grade")
	}
}

func TestFuelCheckoutObservationTransitions(t *testing.T) {
	t.Parallel()
	order := FuelCheckoutOrder{Status: FuelCheckoutStatusAuthorized, AuthorizedMinor: 250000, VolumeML: 50000}
	obs := FuelCheckoutObservation{Status: FuelCheckoutStatusCompleted, SettledMinor: 249000, VolumeML: 49900, OFDFiscalKey: "ofd-1"}
	if err := NormalizeFuelCheckoutObservation(order, &obs); err != nil {
		t.Fatal(err)
	}
	order.Status, order.SettledMinor, order.VolumeML, order.OFDFiscalKey = obs.Status, obs.SettledMinor, obs.VolumeML, obs.OFDFiscalKey
	replay := obs
	if err := NormalizeFuelCheckoutObservation(order, &replay); err != nil {
		t.Fatalf("idempotent replay: %v", err)
	}
	changed := obs
	changed.SettledMinor = 1000
	if err := NormalizeFuelCheckoutObservation(order, &changed); !errors.Is(err, ErrFuelCheckoutConflict) {
		t.Fatalf("changed settlement = %v, want conflict", err)
	}
	otherStatus := obs
	otherStatus.Status = FuelCheckoutStatusCancelled
	if err := NormalizeFuelCheckoutObservation(order, &otherStatus); !errors.Is(err, ErrFuelCheckoutConflict) {
		t.Fatalf("changed status = %v, want conflict", err)
	}
	tooMuch := FuelCheckoutObservation{Status: FuelCheckoutStatusPartial, SettledMinor: 250001, VolumeML: 1000}
	if err := NormalizeFuelCheckoutObservation(FuelCheckoutOrder{Status: FuelCheckoutStatusAuthorized, AuthorizedMinor: 250000}, &tooMuch); err == nil {
		t.Fatal("accepted settlement above hold")
	}
	cancelled := FuelCheckoutObservation{Status: FuelCheckoutStatusCancelled, SettledMinor: 500, VolumeML: 500, OFDFiscalKey: "x"}
	if err := NormalizeFuelCheckoutObservation(FuelCheckoutOrder{Status: FuelCheckoutStatusDispensing}, &cancelled); err != nil {
		t.Fatal(err)
	}
	if cancelled.SettledMinor != 0 || cancelled.VolumeML != 0 || cancelled.OFDFiscalKey != "" {
		t.Fatalf("cancelled observation = %+v", cancelled)
	}
}

func TestSandboxFuelCheckoutAdapter(t *testing.T) {
	t.Parallel()
	adapter := NewSandboxFuelCheckout()
	if adapter.Provider() != FuelCheckoutSandboxProvider {
		t.Fatalf("provider = %q", adapter.Provider())
	}
	init, err := adapter.Init(context.Background(), "key", FuelCheckoutInit{})
	if err != nil || !strings.HasPrefix(init.ExternalOrderID, "sbx-") || init.Status != FuelCheckoutStatusAuthorized {
		t.Fatalf("init = %+v, %v", init, err)
	}
	order := FuelCheckoutOrder{ExternalOrderID: init.ExternalOrderID, Status: init.Status, AuthorizedMinor: 250000, VolumeML: 50000}
	obs, err := adapter.Reconcile(context.Background(), order, nil)
	if err != nil || obs.Status != FuelCheckoutStatusCompleted || obs.SettledMinor != 250000 || obs.VolumeML != 50000 || obs.OFDFiscalKey == "" {
		t.Fatalf("default reconcile = %+v, %v", obs, err)
	}
	explicit := FuelCheckoutObservation{Status: FuelCheckoutStatusFailed}
	got, err := adapter.Reconcile(context.Background(), order, &explicit)
	if err != nil || got != explicit {
		t.Fatalf("explicit reconcile = %+v, %v", got, err)
	}
}
