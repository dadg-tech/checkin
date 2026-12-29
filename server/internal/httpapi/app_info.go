package httpapi

import (
	"net/http"
	"net/url"
	"runtime/debug"
	"strings"
)

type appInfoResponse struct {
	Version       string `json:"version"`
	SupportBotURL string `json:"supportBotUrl,omitempty"`
	CommunityURL  string `json:"communityUrl,omitempty"`
	MCPSitesURL   string `json:"mcpSitesUrl,omitempty"`
}

func appInfo(config Config, sitesCallback *url.URL) http.HandlerFunc {
	info := appInfoResponse{Version: buildVersion()}
	if u := publicHTTPSURL(config.SupportBotURL); u != nil && u.Host == "t.me" && strings.Trim(u.Path, "/") != "" {
		info.SupportBotURL = u.String()
	}
	if u := publicHTTPSURL(config.CommunityURL); u != nil && u.Host == "t.me" && strings.Trim(u.Path, "/") != "" {
		info.CommunityURL = u.String()
	}
	if sitesCallback != nil {
		info.MCPSitesURL = "https://" + sitesCallback.Host + "/"
	}
	return func(w http.ResponseWriter, r *http.Request) {
		sendJSON(w, http.StatusOK, info)
	}
}

func buildVersion() string {
	if info, ok := debug.ReadBuildInfo(); ok {
		if info.Main.Version != "" && info.Main.Version != "(devel)" {
			return info.Main.Version
		}
		for _, setting := range info.Settings {
			if setting.Key == "vcs.revision" {
				return setting.Value
			}
		}
	}
	return "dev"
}

func publicHTTPSURL(raw string) *url.URL {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Fragment != "" {
		return nil
	}
	return u
}
