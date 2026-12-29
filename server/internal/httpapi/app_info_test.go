package httpapi_test

import (
	"maps"
	"testing"

	"checkin/server/internal/auth"
	"checkin/server/internal/httpapi"
)

func TestPublicAppInfo(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), auth.Config{}, "")
	identity := auth.New(garage.db, auth.Config{})
	t.Cleanup(identity.Close)

	for _, tc := range []struct {
		name   string
		config httpapi.Config
		links  map[string]string
	}{
		{
			name: "configured",
			config: httpapi.Config{
				SupportBotURL:       "https://t.me/checkin_test_support_bot",
				CommunityURL:        "https://t.me/checkin_test_channel",
				MCPSitesRedirectURL: "https://sites.example/oauth/return",
			},
			links: map[string]string{
				"supportBotUrl": "https://t.me/checkin_test_support_bot",
				"communityUrl":  "https://t.me/checkin_test_channel",
				"mcpSitesUrl":   "https://sites.example/",
			},
		},
		{
			name:   "bare Telegram URL omitted",
			config: httpapi.Config{CommunityURL: "https://t.me/"},
		},
		{
			name: "invalid URLs omitted",
			config: httpapi.Config{
				SupportBotURL:       "https://t.me/",
				CommunityURL:        "https://example.org/channel",
				MCPSitesRedirectURL: "https://sites.example/oauth/return?key=value",
			},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			api := httpapi.New(garage.db, identity, tc.config)
			w := request(api, "GET", "/api/v1/info", "", nil)
			info := response[map[string]string](t, w, 200)
			if info["version"] == "" || len(w.Result().Cookies()) != 0 {
				t.Fatalf("unexpected public app info or session cookie: %v", info)
			}
			delete(info, "version")
			if !maps.Equal(info, tc.links) {
				t.Fatalf("public links = %v, want %v", info, tc.links)
			}
		})
	}
}
