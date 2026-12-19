package main

import (
	"maps"
	"slices"
	"testing"
	"time"
)

type testEnv map[string]string

func (e testEnv) get(key string) string { return e[key] }

func TestClubAccessConfig(t *testing.T) {
	t.Parallel()
	env := testEnv{}
	defaults, err := clubAccessConfig(env.get)
	if err != nil || len(defaults.chatIDs) != 0 || defaults.ttl != 10*time.Minute {
		t.Fatalf("defaults = %+v, err = %v", defaults, err)
	}
	env["ACCESS_CHAT_ID"] = "-100"
	env["TRIBUTE_URL"] = "https://example.org/old"
	env["ACCESS_CHECK_TTL"] = "15m"
	legacy, err := clubAccessConfig(env.get)
	if err != nil || !slices.Equal(legacy.chatIDs, []int64{-100}) || legacy.ttl != 15*time.Minute || legacy.tributeURL != "https://example.org/old" {
		t.Fatalf("legacy = %+v, err = %v", legacy, err)
	}
	env["CLUB_CHANNEL_IDS"] = "-200, -300,-200"
	env["TRIBUTE_SUBSCRIBE_URL"] = "https://example.org/new"
	env["ACCESS_CACHE_TTL_SEC"] = "650"
	settings, err := clubAccessConfig(env.get)
	if err != nil || !slices.Equal(settings.chatIDs, []int64{-200, -300}) || settings.ttl != 650*time.Second || settings.tributeURL != "https://example.org/new" {
		t.Fatalf("updated = %+v, err = %v", settings, err)
	}

	for key, values := range map[string][]string{
		"CLUB_CHANNEL_IDS":      {"0", "not-id", "-100,", "-100,,-200"},
		"ACCESS_CACHE_TTL_SEC":  {"-1", "0", "10m", "100000000000000000000"},
		"TRIBUTE_SUBSCRIBE_URL": {"/relative", "http://example.org/pay", "https://", "javascript:example"},
	} {
		for _, value := range values {
			t.Run(key+"="+value, func(t *testing.T) {
				t.Parallel()
				env := maps.Clone(env)
				env[key] = value
				if _, err := clubAccessConfig(env.get); err == nil {
					t.Fatalf("accepted invalid %s=%q", key, value)
				}
			})
		}
	}
}
