package main

import (
	"testing"

	"checkin/server/internal/httpapi"
)

func TestModuleFeatureConfig(t *testing.T) {
	for _, tc := range []struct {
		name string
		env  map[string]string
		want httpapi.ModuleFeatures
	}{
		{"defaults", nil, httpapi.ModuleFeatures{BMW: true, Club: true}},
		{"configured", map[string]string{"CLUB_SERVICES": "[]", "PILOT_PARTNERS": "[]"},
			httpapi.ModuleFeatures{BMW: true, Club: true, Pilot: true}},
		{"explicit enabled", map[string]string{"ENABLE_CLUB": "true", "ENABLE_PILOT": "true"},
			httpapi.ModuleFeatures{BMW: true, Club: true, Pilot: true}},
		{"explicit disabled", map[string]string{"ENABLE_BMW_PACK": "false", "ENABLE_CLUB": "false",
			"ENABLE_PILOT": "false", "CLUB_CHANNEL_IDS": "-123", "PILOT_PARTNERS": "[]"}, httpapi.ModuleFeatures{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := moduleFeatures(func(key string) string { return tc.env[key] })
			if err != nil || got != tc.want {
				t.Fatalf("features = %+v, %v; want %+v", got, err, tc.want)
			}
		})
	}
	if _, err := moduleFeatures(func(string) string { return "typo" }); err == nil {
		t.Fatal("accepted a malformed feature flag")
	}
}
