package domain

import "testing"

func TestVerificationLevelsAndTransparencyIndex(t *testing.T) {
	t.Parallel()
	cases := map[string]VerificationLevel{
		"ofd":                VerificationOFD,
		"qr":                 VerificationOFD,
		"verified_ofd":       VerificationOFD,
		"bank":               VerificationBank,
		"partner":            VerificationPartner,
		"photo":              VerificationPhotoOdo,
		"attachment":         VerificationPhotoOdo,
		"receipt":            VerificationPhotoOdo,
		"home_assistant":     VerificationPhotoOdo,
		"manual":             VerificationSelfReported,
		"":                   VerificationSelfReported,
		"verified_photo_odo": VerificationPhotoOdo,
		"verified_bank":      VerificationBank,
		"verified_partner":   VerificationPartner,
		"self_reported":      VerificationSelfReported,
	}
	for raw, want := range cases {
		if got := VerificationLevelFor(raw); got != want {
			t.Errorf("VerificationLevelFor(%q) = %q, want %q", raw, got, want)
		}
	}
	if VerificationSelfReported.Verified() || VerificationPhotoOdo.Verified() != true {
		t.Fatal("verified level classification broken")
	}
	if got := ComputeTransparencyIndex(nil); got != (TransparencyIndex{}) {
		t.Fatalf("empty index = %+v", got)
	}
	allOFD := ComputeTransparencyIndex([]VerificationEntry{
		{Level: VerificationOFD}, {Level: VerificationOFD},
	})
	if allOFD.Score != 100 || allOFD.Total != 2 || allOFD.Timely != 2 || allOFD.Verified != 2 ||
		allOFD.Breakdown.VerifiedOFD != 2 {
		t.Fatalf("all OFD = %+v", allOFD)
	}
	mixed := ComputeTransparencyIndex([]VerificationEntry{
		{Level: VerificationOFD},
		{Level: VerificationBank},
		{Level: VerificationPartner, Archived: true},
		{Level: VerificationSelfReported},
		{Level: VerificationPhotoOdo},
	})
	// (100 + 90 + 0 + 35 + 70) / 5 = 59
	if mixed.Score != 59 || mixed.Total != 5 || mixed.Timely != 4 || mixed.Verified != 3 ||
		mixed.Breakdown.VerifiedOFD != 1 || mixed.Breakdown.VerifiedBank != 1 ||
		mixed.Breakdown.VerifiedPartner != 1 || mixed.Breakdown.VerifiedPhotoOdo != 1 ||
		mixed.Breakdown.SelfReported != 1 {
		t.Fatalf("mixed = %+v", mixed)
	}
	stale := ComputeTransparencyIndex([]VerificationEntry{{Level: VerificationOFD, Archived: true}})
	if stale.Score != 0 || stale.Timely != 0 || stale.Verified != 0 || stale.Breakdown.VerifiedOFD != 1 {
		t.Fatalf("stale = %+v", stale)
	}
}
