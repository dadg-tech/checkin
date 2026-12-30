package httpapi

import (
	"crypto/rand"
	"html/template"
	"mime"
	"net/http"
	"strconv"
	"strings"

	"checkin/server/internal/readerlanguage"
)

// Wildcards and the API's normal JSON requests keep the protocol response.
func acceptsBrowserPage(r *http.Request) bool {
	var html, json float64
	for _, value := range strings.Split(strings.Join(r.Header.Values("Accept"), ","), ",") {
		kind, params, err := mime.ParseMediaType(value)
		if err != nil {
			continue
		}
		quality := 1.0
		if raw, ok := params["q"]; ok {
			quality, err = strconv.ParseFloat(raw, 64)
			if err != nil || !(quality > 0 && quality <= 1) {
				continue
			}
		}
		switch kind {
		case "text/html":
			html = max(html, quality)
		case "application/json":
			json = max(json, quality)
		}
	}
	return html > json
}

var recoveryPage = template.Must(template.New("recovery").Parse(`<!doctype html>
<html lang="{{.Language}}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{.Title}} · {{.Language.Text "Чек-ин" "Check-in"}}</title>
<style nonce="{{.Nonce}}">
body{color-scheme:light dark;background:Canvas;color:CanvasText;font:17px/1.5 system-ui;max-width:28rem;margin:10vh auto;padding:0 20px;overflow-wrap:anywhere}
h1{font-size:1.55rem;line-height:1.2}a{display:block;color:inherit;text-align:center;min-height:44px;margin:8px auto;padding:12px;box-sizing:border-box}
a:first-of-type{background:CanvasText;color:Canvas;border-radius:14px;text-decoration:none;font-weight:600}
</style></head><body><main>
<h1>{{.Title}}</h1><p>{{.Message}}</p>
{{if .Retry}}<a href="">{{.Language.Text "Повторить загрузку" "Retry preview"}}</a>{{end}}
<a href="/">{{.Language.Text "Открыть Чек-ин" "Open Check-in"}}</a>
</main></body></html>`))

type recoveryContent struct {
	Language              readerlanguage.Language
	Nonce, Title, Message string
	Retry                 bool
}

func renderRecovery(w http.ResponseWriter, r *http.Request, status int, content recoveryContent) {
	content.Nonce = rand.Text()
	h := w.Header()
	h.Del("Content-Length")
	h.Add("Vary", "Accept")
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Cache-Control", "private, no-store")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("X-Robots-Tag", "noindex, nofollow, noarchive")
	h.Set("Content-Security-Policy", "default-src 'none'; style-src 'nonce-"+content.Nonce+"'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
	w.WriteHeader(status)
	if r.Method != http.MethodHead {
		_ = recoveryPage.Execute(w, content)
	}
}

func expiredConsent(w http.ResponseWriter, r *http.Request) {
	if !acceptsBrowserPage(r) {
		oauthError(w, "invalid_request")
		return
	}
	lang := readerLanguage(w, r, "")
	renderRecovery(w, r, http.StatusBadRequest, recoveryContent{
		Language: lang,
		Title:    lang.Text("Запрос на подключение устарел", "This connection request has expired"),
		Message:  lang.Text("Доступ не предоставлен. Вернитесь в приложение, где вы начали подключение, и снова выберите Чек-ин. Подтвердите новый запрос в течение 10 минут.", "No access was granted. Return to the app where you started the connection and select Check-in again. Confirm the new request within 10 minutes."),
	})
}

type previewErrorWriter struct {
	http.ResponseWriter
	request  *http.Request
	replaced bool
}

func (w *previewErrorWriter) WriteHeader(status int) {
	if status < http.StatusBadRequest {
		w.ResponseWriter.WriteHeader(status)
		return
	}
	w.replaced = true
	r := w.request
	lang := readerLanguage(w, r, r.URL.Query().Get("lang"))
	content := recoveryContent{
		Language: lang,
		Title:    lang.Text("Не удалось открыть предпросмотр досье", "Could not open the dossier preview"),
		Message:  lang.Text("Попробуйте загрузить досье ещё раз.", "Try loading the preview again."),
		Retry:    true,
	}
	switch status {
	case http.StatusUnauthorized:
		content.Message = lang.Text("Войдите в Чек-ин и снова откройте предпросмотр из сервисной книжки.", "Sign in to Check-in, then open the preview again from the service book.")
		content.Retry = false
	case http.StatusForbidden, http.StatusNotFound:
		content.Message = lang.Text("Проверьте, что у вас есть доступ к машине. Откройте предпросмотр из её сервисной книжки.", "Check that you have access to the car and open the preview from its service book.")
		content.Retry = false
	}
	renderRecovery(w.ResponseWriter, r, status, content)
}

func (w *previewErrorWriter) Write(p []byte) (int, error) {
	if w.replaced {
		return len(p), nil
	}
	return w.ResponseWriter.Write(p)
}
