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
	for _, valid := range []string{
		"9960440300123456:12345:987654321",
		"fn=9960440300123456&fd=12345&fpd=987654321",
		"fn=9960440300123456&i=12345&fp=987654321&t=20261210T1734&s=100",
	} {
		if !ValidOFDFiscalKey(valid) {
			t.Errorf("ValidOFDFiscalKey(%q) = false, want true", valid)
		}
	}
	for _, invalid := range []string{
		"", "fiscal-1", "qr", "9960440300123456:12345", "abc:12345:987654321",
		"9960440300123456:12a45:987654321", "9960440300123456:12345:987654321:1",
		"fn=9960440300123456&fd=abc&fpd=987654321", "fn=9960440300123456&fd=12345",
		"owner@example.com",
	} {
		if ValidOFDFiscalKey(invalid) {
			t.Errorf("ValidOFDFiscalKey(%q) = true, want false", invalid)
		}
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
