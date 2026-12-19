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
	if _, nonce, ok := strings.Cut(body, "<script nonce=\""); !ok || !strings.Contains(page.Header().Get("Content-Security-Policy"), "'nonce-"+strings.SplitN(nonce, "\"", 2)[0]+"'") {
		t.Fatal("entry script blocked by CSP")
	}
}
