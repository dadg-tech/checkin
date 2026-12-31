package httpapi_test

import (
	"net/http"
	"strings"
	"testing"
)

func TestDossierPreviewHasNoAccountOrCar(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), devConfig(), "")
	cookie := devLogin(t, f.handler)
	page := request(f.handler, "GET", "/v/", "", cookie)
	requireStatus(t, page, http.StatusOK)
	body := page.Body.String()
	if strings.Contains(body, "og:") || strings.Contains(body, "ZgotmplZ") || !strings.Contains(body, "/api/v1/dossier") {
		t.Fatal("expected generic dossier entry page")
	}
	if len(page.Result().Cookies()) != 0 || page.Header().Get("Referrer-Policy") != "no-referrer" ||
		!strings.Contains(page.Header().Get("Cache-Control"), "no-store") {
		t.Fatal("dossier entry must not set cookies, cache data or send referrers")
	}
	english := request(f.handler, "GET", "/v/", "", nil, "Accept-Language", "en-GB,en;q=0.9")
	requireStatus(t, english, http.StatusOK)
	if english.Header().Get("Content-Language") != "en" || !strings.Contains(english.Header().Get("Vary"), "Accept-Language") {
		t.Fatalf("unexpected language headers: %v", english.Header())
	}
	for _, label := range []string{`<html lang="en">`, "Opening the service book", "Try again", "Enable JavaScript", "follow the original link", "unavailable"} {
		if !strings.Contains(english.Body.String(), label) {
			t.Errorf("missing English entry label %q", label)
		}
	}
	if _, nonce, ok := strings.Cut(body, "<script nonce=\""); !ok || !strings.Contains(page.Header().Get("Content-Security-Policy"), "'nonce-"+strings.SplitN(nonce, "\"", 2)[0]+"'") {
		t.Fatal("entry script blocked by CSP")
	}
}
