package httpapi

import (
	"net/http"
	"strings"

	"checkin/server/internal/readerlanguage"
)

func readerLanguage(w http.ResponseWriter, r *http.Request, preference string) readerlanguage.Language {
	lang := readerlanguage.Resolve(preference, strings.Join(r.Header.Values("Accept-Language"), ","))
	w.Header().Add("Vary", "Accept-Language")
	w.Header().Set("Content-Language", string(lang))
	return lang
}

type shareEntryPage struct {
	Nonce    string
	Language readerlanguage.Language
}
