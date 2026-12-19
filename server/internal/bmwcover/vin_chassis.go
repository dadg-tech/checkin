package bmwcover

import (
	_ "embed"
	"strings"
	"sync"
)

//go:embed vin_chassis.tsv
var vinChassisTSV string

var (
	vinChassisOnce sync.Once
	vinChassisData map[string]string
)

// Generated from web/src/lib/bmw-archive.ts and the supplemental keys in bmw-catalog.ts.
// A key is either the VIN type code (positions 4–7) or a 7-character manufacturer prefix plus type code.
func vinChassisMap() map[string]string {
	vinChassisOnce.Do(func() {
		m := make(map[string]string, 4250)
		for line := range strings.SplitSeq(vinChassisTSV, "\n") {
			chassis, keys, ok := strings.Cut(line, "\t")
			if !ok {
				continue
			}
			for key := range strings.FieldsSeq(keys) {
				m[key] = chassis
			}
		}
		vinChassisData = m
	})
	return vinChassisData
}
