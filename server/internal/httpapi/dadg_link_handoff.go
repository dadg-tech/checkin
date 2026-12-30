package httpapi

import (
	"errors"
	"html/template"
	"net/http"

	"checkin/server/internal/auth"
)

// The link can come from another person. Name the account that would be
// connected before the browser signs in to DADG ID.
var dadgHandoffPage = template.Must(template.New("dadg-handoff").Parse(`<!doctype html>
<html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Привязка DADG ID к Чек-ину</title>
<style>body{color-scheme:light dark;background:Canvas;color:CanvasText;font:17px/1.45 system-ui;max-width:26rem;margin:8vh auto;padding:0 20px;overflow-wrap:anywhere}h1{font-size:1.6rem;line-height:1.18}button{display:block;width:100%;margin:20px 0;padding:14px;border-radius:14px;border:0;font:inherit;cursor:pointer;background:#1255cf;color:white}</style>
<main><p>Чек-ин</p><h1>Привязать ваш DADG ID к этому аккаунту?</h1>
<p>Аккаунт: <strong>{{.Name}}</strong>{{if .TelegramID}}<br>Telegram ID: {{.TelegramID}}{{end}}</p>
<p>После привязки вход через ваш DADG ID будет открывать гараж этого аккаунта.</p>
<p>Продолжайте, только если это ваш аккаунт и вы сами начали привязку в Чек-ине. Если ссылку прислал кто-то другой, закройте страницу.</p>
<form method="post" action="/api/v1/auth/dadg/link-handoff"><input type="hidden" name="token" value="{{.Token}}">
<button>Это мой аккаунт, привязать</button></form></main></html>`))

func dadgHandoffHeaders(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
}

func (a *authAPI) dadgLinkHandoff(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET, POST")
		http.Error(w, http.StatusText(http.StatusMethodNotAllowed), http.StatusMethodNotAllowed)
		return
	}
	dadgHandoffHeaders(w)
	token := r.URL.Query().Get("token")
	user, err := a.auth.DADGLinkHandoffAccount(r.Context(), token)
	if err != nil {
		a.dadgHandoffError(w, r, err)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	// Browsers apply form-action to the redirect after a submission too, so it
	// would block DADG ID. The form target is fixed in the template instead.
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
	_ = dadgHandoffPage.Execute(w, struct {
		Name, Token string
		TelegramID  int64
	}{user.DisplayName, token, user.TelegramID})
}

func (a *authAPI) confirmDADGLinkHandoff(w http.ResponseWriter, r *http.Request) {
	dadgHandoffHeaders(w)
	if !oauthForm(w, r) {
		return
	}
	location, err := a.auth.FinishDADGLinkHandoff(r.Context(), r.PostForm.Get("token"))
	if err != nil {
		a.dadgHandoffError(w, r, err)
		return
	}
	http.Redirect(w, r, location, http.StatusSeeOther)
}

func (a *authAPI) dadgHandoffError(w http.ResponseWriter, r *http.Request, err error) {
	if errors.Is(err, auth.ErrDADGInvalidLogin) {
		http.Redirect(w, r, dadgAuthRedirect(a.auth.DefaultReturnTo(), "invalid_login"), http.StatusSeeOther)
		return
	}
	a.authError(w, r, err)
}
