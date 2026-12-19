package httpapi_test

import (
	"net/http"
	"os"
	"path/filepath"
	"testing"
)

func TestPartsFrontend(t *testing.T) {
	t.Parallel()
	dist := t.TempDir()
	partsDir := filepath.Join(dist, "parts")
	if err := os.Mkdir(partsDir, 0700); err != nil {
		t.Fatal(err)
	}
	for name, content := range map[string]string{
		"index.html":       "<html>Garage</html>",
		"parts/index.html": "<html>Parts and tires</html>",
		"parts/app.js":     "console.log('parts')",
	} {
		if err := os.WriteFile(filepath.Join(dist, name), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	api := openGarage(t, t.TempDir(), devConfig(), dist).handler
	root := request(api, "GET", "/", "", nil)
	for _, path := range []string{"/parts", "/parts/", "/parts/index.html", "/parts/tires", "/parts/app.js/", "/parts/%2e%2e/index.html"} {
		page := request(api, "GET", path, "", nil)
		requireStatus(t, page, http.StatusOK)
		if page.Body.String() != "<html>Parts and tires</html>" {
			t.Errorf("%s body = %q", path, page.Body.String())
		}
		for name, want := range map[string]string{
			"Content-Security-Policy": root.Header().Get("Content-Security-Policy"),
			"Referrer-Policy":         "strict-origin",
			"Cache-Control":           "no-cache",
			"X-Robots-Tag":            "noindex, nofollow, noarchive",
		} {
			if got := page.Header().Get(name); got != want {
				t.Errorf("%s %s = %q, want %q", path, name, got, want)
			}
		}
	}
	if err := os.Remove(filepath.Join(partsDir, "index.html")); err != nil {
		t.Fatal(err)
	}
	requireStatus(t, request(api, "GET", "/parts/", "", nil), http.StatusNotFound)
	asset := request(api, "GET", "/parts/app.js", "", nil)
	requireStatus(t, asset, http.StatusOK)
	if asset.Body.String() != "console.log('parts')" {
		t.Errorf("asset body = %q", asset.Body.String())
	}
}
