package httpapi

import (
	"encoding/json"
	"net/http"
	"os"
	"strings"

	"checkin/server/internal/bmwcover"
	"checkin/server/internal/domain"
)

func presentCover(car domain.Car, photoURL, base string) (body, id, source, card, share string) {
	source = car.CoverSource
	if source == "" {
		source = bmwcover.SourceDefault
	}
	id = car.CoverCatalogID
	body = car.BodyCode
	if source == bmwcover.SourceCustom && photoURL != "" {
		if id == "" {
			id = bmwcover.DefaultID
		}
		return body, id, source, photoURL, photoURL
	}
	if source != bmwcover.SourceCatalog || id == "" || id == bmwcover.DefaultID {
		return "", bmwcover.DefaultID, bmwcover.SourceDefault,
			bmwcover.AssetURL(base, bmwcover.DefaultID, "card"),
			bmwcover.AssetURL(base, bmwcover.DefaultID, "share")
	}
	return body, id, source,
		bmwcover.AssetURL(base, id, "card"),
		bmwcover.AssetURL(base, id, "share")
}

func (a *garageAPI) bmwCovers(w http.ResponseWriter, r *http.Request) {
	sendJSON(w, http.StatusOK, a.manifest)
}

func (a *garageAPI) serveCover(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}
	rest := strings.TrimPrefix(r.URL.Path, "/assets/bmw-covers/")
	if rest == bmwcover.Version+"/manifest.json" {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "public, max-age=3600")
		if r.Method == http.MethodHead {
			return
		}
		_ = json.NewEncoder(w).Encode(a.manifest)
		return
	}
	parts := strings.Split(rest, "/")
	if len(parts) != 3 {
		http.NotFound(w, r)
		return
	}
	path, err := bmwcover.FilePath(a.coversDir, parts[0], parts[1], parts[2])
	if err != nil {
		http.NotFound(w, r)
		return
	}
	file, err := os.Open(path)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || info.IsDir() {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "image/webp")
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	http.ServeContent(w, r, parts[2], info.ModTime(), file)
}
