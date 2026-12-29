package httpapi

import (
	"bytes"
	"crypto/rand"
	_ "embed"
	"errors"
	"fmt"
	"html/template"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

//go:embed dossier.html
var dossierHTML string

var dossierTemplate = template.Must(template.New("dossier").Funcs(template.FuncMap{
	"date":   domain.FormatDateRU,
	"rubles": domain.FormatRublesRU,
	"km":     domain.FormatOdometerRU,
	"verification": func(level domain.VerificationLevel) string {
		switch level {
		case domain.VerificationOFD:
			return "чек ОФД"
		case domain.VerificationBank:
			return "банковская операция"
		case domain.VerificationPartner:
			return "подтверждённый сервис"
		case domain.VerificationPhotoOdo:
			return "фото или файл"
		default:
			return "со слов владельца"
		}
	},
	"shortDate": func(s string) string {
		t, err := time.Parse(time.DateOnly, s)
		if err != nil {
			return s
		}
		return t.Format("02.01.2006")
	},
}).Parse(dossierHTML))

type dossierPage struct {
	store.Dossier
	Nonce, Origin, Path, Today                  string
	Period, Measurements, Receipts, Attachments string
	Total                                       int
	RecordedEvidence                            int
	Preview                                     bool
	Graph                                       *mileageGraph
}

func (a *sharingAPI) publicDossier(publicURL string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		today := domain.Today()
		token := ""
		if values := r.Header.Values("X-Dossier-Token"); len(values) == 1 {
			token = values[0]
		}
		d, err := a.store.Dossier(r.Context(), token, today)
		if errors.Is(err, store.ErrNotFound) {
			http.Error(w, "Досье недоступно. Проверьте ссылку или запросите новую у владельца.", http.StatusNotFound)
			return
		}
		if err != nil {
			slog.Error("load public service book", "error", err)
			http.Error(w, "Не удалось загрузить досье.", http.StatusInternalServerError)
			return
		}
		renderDossier(w, r, publicURL, today, d, false)
	}
}

func (a *sharingAPI) previewDossier(publicURL string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		today := domain.Today()
		d, err := carRequest(r).sharing.PreviewDossier(r.Context(), today, r.URL.Query().Get("hideAmounts") == "false")
		if err != nil {
			handleError(w, r, err)
			return
		}
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-Robots-Tag", "noindex, nofollow, noarchive")
		renderDossier(w, r, publicURL, today, d, true)
	}
}

func renderDossier(w http.ResponseWriter, r *http.Request, publicURL, today string, d store.Dossier, preview bool) {
	origin, err := url.Parse(publicURL)
	if err != nil || origin.Host == "" || (origin.Scheme != "http" && origin.Scheme != "https") {
		origin = &url.URL{Scheme: "https", Host: r.Host}
		if r.TLS == nil && r.Header.Get("X-Forwarded-Proto") != "https" {
			origin.Scheme = "http"
		}
	}
	page := dossierPage{
		Dossier: d, Nonce: rand.Text(), Today: today, Preview: preview,
		Origin: origin.Scheme + "://" + origin.Host, Path: "/v/",
		Total:        len(d.Readings) + len(d.Works),
		Period:       livePeriod(d.LiveSince, d.LiveUntil),
		Measurements: countLabel(len(d.Readings), "замер", "замера", "замеров") + " пробега",
		Receipts:     fmt.Sprintf("Чеки, заказ-наряды и QR — %d", d.ReceiptCount),
		Graph:        plotMileage(d.Readings),
	}
	for _, work := range d.Works {
		switch work.Evidence {
		case "qr", "receipt", "attachment":
			page.RecordedEvidence++
		}
	}
	if n := d.AttachmentCount; n > 0 {
		page.Attachments = countLabel(n, "работа", "работы", "работ") + " с файлом"
	}
	var buf bytes.Buffer
	if err := dossierTemplate.Execute(&buf, page); err != nil {
		slog.Error("render public service book", "error", err)
		http.Error(w, "Не удалось показать досье.", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	policy := "default-src 'none'; img-src 'self'; style-src 'nonce-" + page.Nonce + "'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
	if preview {
		policy += "; script-src 'nonce-" + page.Nonce + "'"
	}
	w.Header().Set("Content-Security-Policy", policy)
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = w.Write(buf.Bytes())
	}
}

func countLabel(n int, one, few, many string) string {
	word := many
	if n%100 < 11 || n%100 > 14 {
		switch n % 10 {
		case 1:
			word = one
		case 2, 3, 4:
			word = few
		}
	}
	return fmt.Sprintf("%d %s", n, word)
}

// Measure only the span actually covered by timely entries, never an
// open-ended interval from a single old record to the current day.
func livePeriod(first, last string) string {
	start, err := time.Parse(time.DateOnly, first)
	if err != nil {
		return ""
	}
	end, err := time.Parse(time.DateOnly, last)
	if err != nil || !end.After(start) {
		return ""
	}
	months := 12*(end.Year()-start.Year()) + int(end.Month()-start.Month())
	if end.Day() < start.Day() {
		months--
	}
	if months < 1 {
		return countLabel(int(end.Sub(start)/(24*time.Hour)), "день", "дня", "дней")
	}
	var parts []string
	if months >= 12 {
		parts = append(parts, fmt.Sprintf("%d г.", months/12))
	}
	if months%12 > 0 {
		parts = append(parts, fmt.Sprintf("%d мес.", months%12))
	}
	return strings.Join(parts, " ")
}

type mileageGraph struct {
	First, Last string
	Min, Max    int64
	Points      string
	Markers     []mileageMarker
	HasArchive  bool
}

type mileageMarker struct {
	X, Y     string
	Archived bool
}

// Plot calendar time, not sequence numbers: six months without any entries
// should remain visible even with a dense cluster of recent measurements.
func plotMileage(rows []store.DossierReading) *mileageGraph {
	if len(rows) == 0 {
		return nil
	}
	g := &mileageGraph{
		First: rows[len(rows)-1].RecordedDate, Last: rows[0].RecordedDate,
		Min: rows[0].OdometerKm, Max: rows[0].OdometerKm,
	}
	for _, r := range rows {
		g.Min, g.Max = min(g.Min, r.OdometerKm), max(g.Max, r.OdometerKm)
	}
	start, _ := time.Parse(time.DateOnly, g.First)
	end, _ := time.Parse(time.DateOnly, g.Last)
	var points strings.Builder
	for i := len(rows) - 1; i >= 0; i-- {
		r := rows[i]
		x, y := 50.0, 50.0
		if end.After(start) {
			date, _ := time.Parse(time.DateOnly, r.RecordedDate)
			x = 100 * float64(date.Unix()-start.Unix()) / float64(end.Unix()-start.Unix())
		}
		if g.Max > g.Min {
			y = 100 * float64(g.Max-r.OdometerKm) / float64(g.Max-g.Min)
		}
		p := mileageMarker{fmt.Sprintf("%.3f", x), fmt.Sprintf("%.3f", y), r.Archived}
		g.HasArchive = g.HasArchive || r.Archived
		g.Markers = append(g.Markers, p)
		fmt.Fprintf(&points, "%s,%s ", p.X, p.Y)
	}
	g.Points = points.String()
	return g
}
