package domain

import (
	"net/url"
	"strings"
)

// VerificationLevel is the strongest provenance signal known for one history
// entry. Levels are ordered from independent, machine-checkable evidence down
// to the owner's own statement.
type VerificationLevel string

const (
	VerificationOFD          VerificationLevel = "verified_ofd"
	VerificationBank         VerificationLevel = "verified_bank"
	VerificationPartner      VerificationLevel = "verified_partner"
	VerificationPhotoOdo     VerificationLevel = "verified_photo_odo"
	VerificationSelfReported VerificationLevel = "self_reported"
)

// VerificationEntry is the minimal pure input for the transparency index.
type VerificationEntry struct {
	Level    VerificationLevel
	Archived bool
}

// TransparencyBreakdown counts entries by their strongest verification level.
type TransparencyBreakdown struct {
	VerifiedOFD      int `json:"verifiedOfd"`
	VerifiedBank     int `json:"verifiedBank"`
	VerifiedPartner  int `json:"verifiedPartner"`
	VerifiedPhotoOdo int `json:"verifiedPhotoOdo"`
	SelfReported     int `json:"selfReported"`
}

// TransparencyIndex is a deterministic 0-100 score over the full history.
// Only timely entries contribute to the score; archived entries still appear
// in the breakdown so the denominator never hides stale records.
type TransparencyIndex struct {
	Score     int                   `json:"score"`
	Total     int                   `json:"total"`
	Timely    int                   `json:"timely"`
	Verified  int                   `json:"verified"`
	Breakdown TransparencyBreakdown `json:"breakdown"`
}

// ValidOFDFiscalKey accepts only the structural identities produced by receipt
// parsing: the canonical colon form fn:i:fp, or a raw/query form carrying
// fn and either fd+fpd or i+fp. Arbitrary user text is never OFD evidence.
func ValidOFDFiscalKey(raw string) bool {
	key := strings.TrimSpace(raw)
	if key == "" || len(key) > 120 {
		return false
	}
	if strings.Contains(key, "=") {
		values, err := url.ParseQuery(key)
		if err != nil {
			return false
		}
		fn := values["fn"]
		document := values["fd"]
		sign := values["fpd"]
		if len(document) == 0 && len(sign) == 0 {
			document = values["i"]
			sign = values["fp"]
		}
		if len(fn) != 1 || len(document) != 1 || len(sign) != 1 {
			return false
		}
		return plausibleOFDFiscalParts(fn[0], document[0], sign[0])
	}
	parts := strings.Split(key, ":")
	if len(parts) != 3 {
		return false
	}
	return plausibleOFDFiscalParts(parts[0], parts[1], parts[2])
}

func plausibleOFDFiscalParts(fn, document, sign string) bool {
	return validOFDDigits(fn) && validOFDDigits(document) && validOFDDigits(sign)
}

func validOFDDigits(value string) bool {
	if len(value) == 0 || len(value) > 20 {
		return false
	}
	for _, r := range value {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

// VerificationLevelFor maps a raw evidence label from persistence to a level.
// Both raw labels and canonical levels are accepted so callers cannot drift.
func VerificationLevelFor(evidence string) VerificationLevel {
	switch strings.ToLower(strings.TrimSpace(evidence)) {
	case "ofd", string(VerificationOFD), "qr":
		return VerificationOFD
	case "bank", string(VerificationBank):
		return VerificationBank
	case "partner", string(VerificationPartner):
		return VerificationPartner
	case "photo_odo", string(VerificationPhotoOdo), "photo", "attachment", "receipt", "home_assistant":
		return VerificationPhotoOdo
	default:
		return VerificationSelfReported
	}
}

// Verified reports whether the level comes from evidence other than the user's
// own manual statement.
func (l VerificationLevel) Verified() bool {
	return l != VerificationSelfReported && l != ""
}

func verificationWeight(level VerificationLevel) int {
	switch level {
	case VerificationOFD:
		return 100
	case VerificationBank:
		return 90
	case VerificationPartner:
		return 80
	case VerificationPhotoOdo:
		return 70
	default:
		return 35
	}
}

// ComputeTransparencyIndex aggregates per-entry levels into one 0-100 score.
// Empty histories score 0; all-timely OFD history scores 100; archived rows
// contribute 0 to the numerator while remaining in the denominator.
func ComputeTransparencyIndex(entries []VerificationEntry) TransparencyIndex {
	var index TransparencyIndex
	if len(entries) == 0 {
		return index
	}
	sum := 0
	for _, entry := range entries {
		level := entry.Level
		if level == "" {
			level = VerificationSelfReported
		}
		index.Total++
		switch level {
		case VerificationOFD:
			index.Breakdown.VerifiedOFD++
		case VerificationBank:
			index.Breakdown.VerifiedBank++
		case VerificationPartner:
			index.Breakdown.VerifiedPartner++
		case VerificationPhotoOdo:
			index.Breakdown.VerifiedPhotoOdo++
		default:
			index.Breakdown.SelfReported++
		}
		if entry.Archived {
			continue
		}
		index.Timely++
		if level.Verified() {
			index.Verified++
		}
		sum += verificationWeight(level)
	}
	index.Score = (sum + index.Total/2) / index.Total
	if index.Score > 100 {
		index.Score = 100
	}
	return index
}
