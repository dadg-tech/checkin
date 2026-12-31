package httpapi

import (
	"crypto/rand"
	_ "embed"
	"html/template"
	"net/http"
)

//go:embed dossier_entry.html
var dossierEntryHTML string

var dossierEntryTemplate = template.Must(template.New("entry").Parse(dossierEntryHTML))

func dossierEntry(w http.ResponseWriter, r *http.Request) {
	nonce := rand.Text()
	lang := readerLanguage(w, r, "")
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; connect-src 'self'; img-src 'self'; style-src 'nonce-"+nonce+"'; script-src 'nonce-"+nonce+"'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
	if r.Method != http.MethodHead {
		_ = dossierEntryTemplate.Execute(w, shareEntryPage{Nonce: nonce, Language: lang})
	}
}
