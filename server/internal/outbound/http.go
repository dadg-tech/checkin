package outbound

import (
	"errors"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
)

func HTTPSURL(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || u.User != nil || u.Fragment != "" {
		return nil, errors.New("invalid outbound URL")
	}
	ip, _ := netip.ParseAddr(u.Hostname())
	loopback := strings.EqualFold(u.Hostname(), "localhost") || ip.Unmap().IsLoopback()
	if u.Scheme != "https" && !(u.Scheme == "http" && loopback) {
		return nil, errors.New("outbound URL requires HTTPS")
	}
	return u, nil
}

func OpenAIBaseURL(raw string) (*url.URL, error) {
	raw = strings.TrimRight(strings.TrimSpace(raw), "/")
	if raw == "" {
		raw = "https://api.openai.com/v1"
	}
	u, err := HTTPSURL(raw)
	if err != nil || u.RawQuery != "" || u.ForceQuery {
		return nil, errors.New("OPENAI_BASE_URL must be an HTTPS URL without query parameters or a local loopback URL")
	}
	return u, nil
}

func WithoutRedirects(client http.Client) http.Client {
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return client
}
