package httpapi

import (
	"testing"

	"checkin/server/internal/domain"
)

func TestSymptomRequestDigestLegacyParity(t *testing.T) {
	zones := []domain.ServiceZone{"front", "rear"}
	for _, odometer := range []*int64{nil, new(int64(12345))} {
		entry := domain.Symptom{Note: "  Стук на холодную  ", Date: "2026-12-01", OdometerKm: odometer}
		got := symptomRequestDigest(entry, nil, odometer, zones)
		legacy := requestDigest(struct {
			Note       string   `json:"note"`
			Date       *string  `json:"date"`
			OdometerKm *int64   `json:"odometerKm"`
			Zones      []string `json:"zones"`
			FileDigest []byte   `json:"fileDigest"`
		}{Note: "Стук на холодную", OdometerKm: odometer, Zones: []string{"front", "rear"}})
		if got != legacy {
			t.Fatalf("legacy digest changed (odometer=%v): got %x want %x", odometer, got, legacy)
		}
	}
	temp := -10
	contextEntry := domain.Symptom{
		Note: "Стук", AmbientTempC: &temp, DrivingConditions: []domain.DrivingCondition{domain.DrivingColdStart},
	}
	if symptomRequestDigest(contextEntry, nil, nil, nil) == symptomRequestDigest(domain.Symptom{Note: "Стук"}, nil, nil, nil) {
		t.Fatal("context fields did not affect the create fingerprint")
	}
}
