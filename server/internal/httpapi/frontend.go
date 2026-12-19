package httpapi

import (
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path"
	"strings"
)

func serveCrawlerMetadata(w http.ResponseWriter, r *http.Request, dist, origin string) bool {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		return false
	}
	switch r.URL.Path {
	case "/robots.txt":
		if origin == "" || dist == "" {
			return false
		}
		data, err := os.ReadFile(path.Join(dist, "robots.txt"))
		if err != nil {
			return false
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		if r.Method == http.MethodGet {
			fmt.Fprintf(w, "%s\nSitemap: %s/sitemap.xml\n", data, origin)
		}
	case "/sitemap.xml":
		if origin == "" {
			http.NotFound(w, r)
			return true
		}
		w.Header().Set("Content-Type", "application/xml; charset=utf-8")
		if r.Method == http.MethodGet {
			fmt.Fprintln(w, `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`)
			fmt.Fprintf(w, "<url><loc>%s/</loc></url>\n", origin)
			fmt.Fprintln(w, "</urlset>")
		}
	default:
		return false
	}
	return true
}

const partsIndex = "parts/index.html"

const shellCSP = "default-src 'none'; base-uri 'none'; object-src 'none'; form-action 'self'; " +
	"script-src 'self' 'wasm-unsafe-eval' https://telegram.org; style-src 'self' 'unsafe-inline'; " +
	"font-src 'self'; media-src 'self' blob:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; " +
	"frame-src tg:; img-src 'self' data: blob: https://tile.openstreetmap.org " +
	"https://t.me https://telegram.org https://*.telegram.org https://*.telesco.pe https://*.telegram-cdn.org"

const workerCSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' https://telegram.org"

func frontendPolicy(assetsBaseURL string) string {
	assets, err := url.Parse(strings.TrimSpace(assetsBaseURL))
	if err == nil && assets.Hostname() != "" && (assets.Scheme == "https" || assets.Scheme == "http") {
		return shellCSP + " " + assets.Scheme + "://" + assets.Host
	}
	return shellCSP
}

func serveFrontend(w http.ResponseWriter, r *http.Request, dist, policy string) {
	if dist == "" {
		http.NotFound(w, r)
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, http.StatusText(http.StatusMethodNotAllowed), http.StatusMethodNotAllowed)
		return
	}

	root, err := os.OpenRoot(dist)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer root.Close()

	asset := strings.TrimPrefix(r.URL.Path, "/")
	if asset == "parts" || strings.HasPrefix(asset, "parts/") {
		if asset != "parts" && asset != partsIndex && asset == path.Clean(asset) && serveAsset(w, r, root, asset, policy) {
			return
		}
		if !serveAsset(w, r, root, partsIndex, policy) {
			http.NotFound(w, r)
		}
		return
	}
	if asset != "" && asset != "index.html" {
		if serveAsset(w, r, root, asset, policy) {
			return
		}
		w.Header().Set("X-Robots-Tag", "noindex, nofollow, noarchive")
	}
	if !serveAsset(w, r, root, "index.html", policy) {
		http.NotFound(w, r)
	}
}

func serveAsset(w http.ResponseWriter, r *http.Request, root *os.Root, path, policy string) bool {
	file, err := root.Open(path)
	if err != nil {
		return false
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return false
	}
	setAssetHeaders(w, path)
	if path == "index.html" || path == partsIndex {
		ancestors := "'self' https://web.telegram.org"
		if r.URL.Path == "/admin" || strings.HasPrefix(r.URL.Path, "/admin/") {
			ancestors = "'none'"
		}
		w.Header().Set("Content-Security-Policy", policy+"; frame-ancestors "+ancestors)
		w.Header().Set("Referrer-Policy", "strict-origin")
		if path == partsIndex {
			w.Header().Set("X-Robots-Tag", "noindex, nofollow, noarchive")
		}
	}
	http.ServeContent(w, r, info.Name(), info.ModTime(), file)
	return true
}

func setAssetHeaders(w http.ResponseWriter, path string) {
	if path == "sw.js" || strings.HasPrefix(path, "assets/worker.min-") || strings.HasPrefix(path, "assets/pdf.worker") {
		w.Header().Set("Content-Security-Policy", workerCSP)
	}
	switch path {
	case "checkin-fuel.shortcut", "checkin-watch.shortcut", "checkin-odometer.yaml", "checkin-grok-bot.zip":
		disposition := `attachment; filename="` + path + `"`
		if path == "checkin-watch.shortcut" {
			disposition += "; filename*=UTF-8''" + url.PathEscape("Записать в Чек-ин.shortcut")
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", disposition)
		w.Header().Set("Cache-Control", "no-cache")
		return
	}
	isManifest := path == "manifest.webmanifest" || strings.HasSuffix(path, ".webmanifest")
	if isManifest {
		w.Header().Set("Content-Type", "application/manifest+json; charset=utf-8")
	}
	switch {
	case path == "index.html" || path == partsIndex || path == "sw.js" || path == "registerSW.js" || isManifest:
		w.Header().Set("Cache-Control", "no-cache")
	case strings.HasPrefix(path, "assets/"):
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	}
}
