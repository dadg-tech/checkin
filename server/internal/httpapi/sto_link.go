package httpapi

import (
	"bytes"
	"crypto/rand"
	_ "embed"
	"errors"
	"html/template"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/photopreview"
	"checkin/server/internal/store"
)

//go:embed sto_entry.html
var stoEntryHTML string

var stoEntryTemplate = template.Must(template.New("sto-entry").Parse(stoEntryHTML))

//go:embed sto_link.html
var stoLinkHTML string

var stoZoneLabels = map[domain.ServiceZone]string{
	"engine": "Мотор", "transmission": "Коробка", "front": "Передняя подвеска",
	"rear": "Задняя подвеска", "brakes": "Тормоза", "wheels": "Колёса",
	"body": "Кузов", "electrical": "Электрика",
}

var stoLinkTemplate = template.Must(template.New("sto-link").Funcs(template.FuncMap{
	"date": domain.FormatDateRU,
	"km":   domain.FormatOdometerRU,
	"zone": func(z domain.ServiceZone) string {
		if label, ok := stoZoneLabels[z]; ok {
			return label
		}
		return string(z)
	},
	"status": func(status string) string {
		switch status {
		case "planned":
			return "В планах"
		case "in_progress":
			return "В работе"
		case "completed":
			return "Завершён"
		}
		return status
	},
	"logKind": func(kind domain.ServiceLogKind) string {
		if kind == "repair" {
			return "Ремонт"
		}
		return "ТО"
	},
	"itemKind": func(kind string) string {
		if kind == "work" {
			return "Работа"
		}
		return "Деталь"
	},
	"fitment": func(side, axle string) string {
		var parts []string
		if axle == "front" {
			parts = append(parts, "передняя ось")
		} else if axle == "rear" {
			parts = append(parts, "задняя ось")
		}
		if side == "left" {
			parts = append(parts, "слева")
		} else if side == "right" {
			parts = append(parts, "справа")
		}
		return strings.Join(parts, " · ")
	},
	"isImage": func(contentType string) bool { return strings.HasPrefix(contentType, "image/") },
	"isVideo": func(contentType string) bool { return strings.HasPrefix(contentType, "video/") },
	"mediaLabel": func(contentType string) string {
		switch {
		case strings.HasPrefix(contentType, "image/"):
			return "фото"
		case strings.HasPrefix(contentType, "video/"):
			return "видео"
		default:
			return "аудио"
		}
	},
}).Parse(stoLinkHTML))

func stoEntry(w http.ResponseWriter, r *http.Request) {
	nonce := rand.Text()
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; connect-src 'self'; img-src 'self'; media-src 'self'; style-src 'nonce-"+nonce+"'; script-src 'nonce-"+nonce+"'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
	if r.Method != http.MethodHead {
		_ = stoEntryTemplate.Execute(w, nonce)
	}
}

func (a *sharingAPI) stoLinkState(w http.ResponseWriter, r *http.Request) {
	state, err := carRequest(r).sharing.StoLinkState(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, state)
}

func (a *sharingAPI) createStoLink(w http.ResponseWriter, r *http.Request) {
	var input store.StoLinkInput
	if !decodeJSON(w, r, &input) {
		return
	}
	link, err := carRequest(r).sharing.CreateStoLink(r.Context(), input)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, struct {
		Path      string `json:"path"`
		ExpiresAt string `json:"expiresAt"`
	}{Path: "/sto/#" + link.Token, ExpiresAt: link.ExpiresAt})
}

func (a *sharingAPI) revokeStoLink(w http.ResponseWriter, r *http.Request) {
	if err := carRequest(r).sharing.RevokeStoLink(r.Context()); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type stoPage struct {
	store.StoDossier
	Nonce, Origin, Today string
}

func (a *sharingAPI) publicStoLink(publicURL string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		token := ""
		if values := r.Header.Values("X-Sto-Token"); len(values) == 1 {
			token = values[0]
		}
		today := domain.Today()
		d, err := a.store.StoDossier(r.Context(), token)
		if errors.Is(err, store.ErrNotFound) {
			http.Error(w, "Ссылка для СТО недоступна. Проверьте срок действия или запросите новую у владельца.", http.StatusNotFound)
			return
		}
		if err != nil {
			slog.Error("load workshop link", "error", err)
			http.Error(w, "Не удалось загрузить подборку для СТО.", http.StatusInternalServerError)
			return
		}
		origin, err := url.Parse(publicURL)
		if err != nil || origin.Host == "" || (origin.Scheme != "http" && origin.Scheme != "https") {
			origin = &url.URL{Scheme: "https", Host: r.Host}
			if r.TLS == nil && r.Header.Get("X-Forwarded-Proto") != "https" {
				origin.Scheme = "http"
			}
		}
		page := stoPage{
			StoDossier: d, Nonce: rand.Text(), Today: today,
			Origin: origin.Scheme + "://" + origin.Host,
		}
		var buf bytes.Buffer
		if err := stoLinkTemplate.Execute(&buf, page); err != nil {
			slog.Error("render workshop link", "error", err)
			http.Error(w, "Не удалось показать подборку для СТО.", http.StatusInternalServerError)
			return
		}
		// The media cookie is scoped to the selected media endpoint only. The
		// token itself stays out of the document and out of request URLs.
		http.SetCookie(w, &http.Cookie{
			Name:     "checkin_sto_link",
			Value:    token,
			Path:     prefix + "/sto-share/media",
			MaxAge:   store.StoLinkMaxDays * 24 * 60 * 60,
			HttpOnly: true,
			SameSite: http.SameSiteStrictMode,
			Secure:   r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https"),
		})
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'nonce-"+page.Nonce+"'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
		w.WriteHeader(http.StatusOK)
		if r.Method != http.MethodHead {
			_, _ = w.Write(buf.Bytes())
		}
	}
}

func (a *sharingAPI) publicStoMedia(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	cookie, err := r.Cookie("checkin_sto_link")
	if err != nil || cookie.Value == "" {
		http.Error(w, "Файл недоступен.", http.StatusNotFound)
		return
	}
	id, err := strconv.ParseInt(r.PathValue("symptomId"), 10, 64)
	if err != nil || id <= 0 {
		http.Error(w, "Файл недоступен.", http.StatusNotFound)
		return
	}
	filePath, contentType, err := a.store.StoMedia(r.Context(), cookie.Value, id)
	if errors.Is(err, store.ErrNotFound) {
		http.Error(w, "Файл недоступен.", http.StatusNotFound)
		return
	}
	if err != nil {
		slog.Error("resolve workshop media", "error", err)
		http.Error(w, "Не удалось открыть файл.", http.StatusInternalServerError)
		return
	}
	file, err := a.media.Open(filePath)
	if err != nil {
		http.Error(w, "Файл недоступен.", http.StatusNotFound)
		return
	}
	defer file.Close()
	if isPreviewImage(contentType) {
		preview, err := photopreview.Make(r.Context(), file, domain.MaxAttachmentBytes)
		serveImagePreview(w, r, filePath, imagePreview{data: preview.Data, contentType: preview.ContentType}, err)
		return
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Content-Disposition", "inline")
	http.ServeContent(w, r, "media", time.Time{}, file)
}
