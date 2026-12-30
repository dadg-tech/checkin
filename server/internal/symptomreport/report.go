// Package symptomreport writes a self-contained copy for a mechanic. It contains
// no garage URLs, Telegram identifiers or credentials.
package symptomreport

import (
	"bufio"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"html"
	"io"
	"strings"

	"checkin/server/internal/domain"
	"checkin/server/internal/photopreview"
	"checkin/server/internal/readerlanguage"
	"checkin/server/internal/uploads"
)

const Filename = "checkin-sto.html"

const reportStyle = `<style>
body{margin:32px auto;padding:0 20px;max-width:620px;font:16px/1.45 system-ui,sans-serif;color:#182331;overflow-wrap:anywhere}
small{font-weight:600;color:#54667a}h1{font-size:26px;margin:4px 0 18px}
article{border-top:1px solid #d0d8e0;break-inside:avoid;padding:16px 0}
b{font-size:14px;color:#245497}p{white-space:pre-wrap;margin:6px 0 10px}
video,audio,img{display:block;width:100%;max-width:360px;max-height:320px;object-fit:contain;border-radius:10px}
</style>`

// FileStore is the read-only upload port report generation needs.
type FileStore interface {
	Open(key string) (uploads.File, error)
}

func Write(ctx context.Context, out io.Writer, files FileStore, carName string, entries []domain.Symptom) error {
	return WriteLocalized(ctx, out, files, carName, entries, readerlanguage.Russian)
}

func WriteLocalized(ctx context.Context, out io.Writer, files FileStore, carName string, entries []domain.Symptom, lang readerlanguage.Language) error {
	w := bufio.NewWriter(out)
	title := lang.Text("Дневник симптомов для СТО", "Symptom diary for the workshop")
	fmt.Fprintf(w, `<!doctype html>
<html lang="%s"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'">
<title>%s</title>%s<body><small>%s</small><h1>%s</h1>`,
		html.EscapeString(string(lang)), title, reportStyle, title, html.EscapeString(carName))
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return err
		}
		km := lang.Text("пробег не указан", "mileage not recorded")
		if entry.OdometerKm != nil {
			km = lang.Odometer(*entry.OdometerKm)
		}
		fmt.Fprintf(w, "<article><b>%s · %s</b><p>%s</p>", html.EscapeString(lang.Date(entry.Date)), km, html.EscapeString(entry.Note))
		if entry.FilePath != "" {
			if err := writeRecording(ctx, w, files, entry, lang); err != nil {
				return err
			}
		}
		w.WriteString("</article>")
	}
	w.WriteString("</body></html>")
	return w.Flush()
}

func writeRecording(ctx context.Context, w io.Writer, files FileStore, entry domain.Symptom, lang readerlanguage.Language) error {
	file, err := files.Open(entry.FilePath)
	if err != nil {
		return err
	}
	defer file.Close()

	if strings.HasPrefix(entry.ContentType, "image/") {
		preview, err := photopreview.Make(ctx, file, domain.MaxAttachmentBytes)
		if errors.Is(err, photopreview.ErrUnavailable) {
			_, err = fmt.Fprintf(w, "<p>%s</p>", lang.Text("Фото недоступно в отчёте.", "This photo is unavailable in the report."))
			return err
		}
		if err != nil {
			return err
		}
		alt := entry.Note
		if strings.TrimSpace(alt) == "" {
			alt = lang.Text("Фото симптома", "Symptom photo")
		}
		fmt.Fprintf(w, `<img alt="%s" src="data:%s;base64,`, html.EscapeString(alt), html.EscapeString(preview.ContentType))
		encoder := base64.NewEncoder(base64.StdEncoding, w)
		if _, err := encoder.Write(preview.Data); err != nil {
			return err
		}
		if err := encoder.Close(); err != nil {
			return err
		}
		_, err = w.Write([]byte(`">`))
		return err
	}
	tag := "audio"
	label := lang.Text("Аудиозапись симптома", "Symptom audio")
	if strings.HasPrefix(entry.ContentType, "video/") {
		tag = "video"
		label = lang.Text("Видео симптома", "Symptom video")
	}
	fmt.Fprintf(w, `<%s controls playsinline preload="none" aria-label="%s" src="data:%s;base64,`, tag, label, html.EscapeString(entry.ContentType))
	encoder := base64.NewEncoder(base64.StdEncoding, w)
	if _, err := io.Copy(encoder, file); err != nil {
		return err
	}
	if err := encoder.Close(); err != nil {
		return err
	}
	_, err = fmt.Fprintf(w, `"></%s>`, tag)
	return err
}
