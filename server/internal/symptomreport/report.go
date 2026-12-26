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
	"checkin/server/internal/uploads"
)

const Filename = "checkin-sto.html"

const header = `<!doctype html>
<html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'">
<title>Дневник симптомов для СТО</title>
<style>
body{margin:32px auto;padding:0 20px;max-width:620px;font:16px/1.45 system-ui,sans-serif;color:#182331;overflow-wrap:anywhere}
small{font-weight:600;color:#54667a}h1{font-size:26px;margin:4px 0 18px}
article{border-top:1px solid #d0d8e0;break-inside:avoid;padding:16px 0}
b{font-size:14px;color:#245497}p{white-space:pre-wrap;margin:6px 0 10px}
video,audio,img{display:block;width:100%;max-width:360px;max-height:320px;object-fit:contain;border-radius:10px}
</style><body><small>Дневник симптомов для СТО</small>`

// FileStore is the read-only upload port report generation needs.
type FileStore interface {
	Open(key string) (uploads.File, error)
}

func Write(ctx context.Context, out io.Writer, files FileStore, carName string, entries []domain.Symptom) error {
	w := bufio.NewWriter(out)
	fmt.Fprintf(w, "%s<h1>%s</h1>", header, html.EscapeString(carName))
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return err
		}
		km := "пробег не указан"
		if entry.OdometerKm != nil {
			km = domain.FormatOdometerRU(*entry.OdometerKm)
		}
		fmt.Fprintf(w, "<article><b>%s · %s</b><p>%s</p>", html.EscapeString(domain.FormatDateRU(entry.Date)), km, html.EscapeString(entry.Note))
		if entry.FilePath != "" {
			if err := writeRecording(ctx, w, files, entry); err != nil {
				return err
			}
		}
		w.WriteString("</article>")
	}
	w.WriteString("</body></html>")
	return w.Flush()
}

func writeRecording(ctx context.Context, w io.Writer, files FileStore, entry domain.Symptom) error {
	file, err := files.Open(entry.FilePath)
	if err != nil {
		return err
	}
	defer file.Close()

	if strings.HasPrefix(entry.ContentType, "image/") {
		preview, err := photopreview.Make(ctx, file, domain.MaxAttachmentBytes)
		if errors.Is(err, photopreview.ErrUnavailable) {
			_, err = w.Write([]byte(`<p>Фото недоступно в отчёте.</p>`))
			return err
		}
		if err != nil {
			return err
		}
		fmt.Fprintf(w, `<img alt="%s" src="data:%s;base64,`, html.EscapeString(entry.Note), html.EscapeString(preview.ContentType))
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
	if strings.HasPrefix(entry.ContentType, "video/") {
		tag = "video"
	}
	fmt.Fprintf(w, `<%s controls playsinline preload="none" src="data:%s;base64,`, tag, html.EscapeString(entry.ContentType))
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
