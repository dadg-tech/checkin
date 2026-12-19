package bmwcover

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"checkin/server/internal/domain"
)

const (
	Version   = "v1"
	DefaultID = "_default__neutral-studio"

	SourceCatalog = "catalog"
	SourceCustom  = "custom"
	SourceDefault = "default"
)

type Body struct {
	ID     string `json:"id"`
	Series string `json:"series"`
	Name   string `json:"name"`
	Code   string `json:"code"`
	Card   string `json:"card"`
	Share  string `json:"share"`
}

func (b Body) Placeholder() bool { return b.ID == DefaultID }

type Manifest struct {
	Version string `json:"version"`
	Bodies  []Body `json:"bodies"`
	byID    map[string]Body
}

type State struct {
	VIN, Name, Spec string
	HasPhoto        bool
	Pinned          bool
	CatalogID       string
	BodyCode        string
	Source          string
}

var idPattern = regexp.MustCompile(`^[a-z0-9_][a-z0-9_-]{0,80}$`)

func Pilot() Manifest {
	return indexManifest(Manifest{Version: Version, Bodies: pilotBodies()})
}

func Load(dir string) Manifest {
	data, err := os.ReadFile(filepath.Join(dir, Version, "manifest.json"))
	if err != nil {
		return Pilot()
	}
	var parsed Manifest
	if json.Unmarshal(data, &parsed) != nil || parsed.Version != Version || len(parsed.Bodies) == 0 {
		return Pilot()
	}
	for _, body := range parsed.Bodies {
		if !idPattern.MatchString(body.ID) || body.Card == "" || body.Share == "" {
			return Pilot()
		}
	}
	return indexManifest(parsed)
}

func indexManifest(m Manifest) Manifest {
	m.byID = make(map[string]Body, len(m.Bodies))
	for _, body := range m.Bodies {
		m.byID[body.ID] = body
	}
	return m
}

func (m Manifest) ready() Manifest {
	if len(m.byID) == 0 {
		return Pilot()
	}
	return m
}

func (m Manifest) Apply(in State, explicit *string) (State, error) {
	m = m.ready()
	out := in
	if explicit != nil {
		id := strings.TrimSpace(*explicit)
		if id == "" {
			out.Pinned = false
		} else {
			body, ok := m.byID[id]
			if !ok || body.Placeholder() {
				return State{}, &domain.ValidationError{Field: "coverCatalogId", Message: "Выберите кузов из каталога."}
			}
			out.Pinned = true
			out.CatalogID = body.ID
			out.BodyCode = body.Code
		}
	}
	if !out.Pinned {
		match := Match(in.VIN, in.Name, in.Spec)
		out.CatalogID = match.CatalogID
		out.BodyCode = match.BodyCode
		out.Pinned = false
	} else if body, ok := m.byID[out.CatalogID]; !ok || body.Placeholder() {
		match := Match(in.VIN, in.Name, in.Spec)
		out.CatalogID = match.CatalogID
		out.BodyCode = match.BodyCode
		out.Pinned = false
	} else {
		out.CatalogID = body.ID
		out.BodyCode = body.Code
	}
	if in.HasPhoto {
		out.Source = SourceCustom
		if out.CatalogID == "" {
			out.CatalogID = DefaultID
		}
		return out, nil
	}
	if out.CatalogID != "" && out.CatalogID != DefaultID {
		out.Source = SourceCatalog
		return out, nil
	}
	out.Source = SourceDefault
	out.CatalogID = DefaultID
	out.BodyCode = ""
	return out, nil
}

func pilotBodies() []Body {
	rows := []struct {
		series, name, code string
	}{
		{"3", "3 Series", "E46"},
		{"3", "3 Series", "E90/E91/E92/E93"},
		{"3", "3 Series", "F30/F31"},
		{"3", "3 Series", "G20/G21"},
		{"5", "5 Series", "E39"},
		{"5", "5 Series", "E60/E61"},
		{"5", "5 Series", "F10/F11"},
		{"5", "5 Series", "G30/G31"},
		{"5", "5 Series", "G60/G61"},
		{"X", "X3", "E83"},
		{"X", "X3", "F25"},
		{"X", "X3", "G01"},
		{"X", "X5", "E53"},
		{"X", "X5", "E70"},
		{"X", "X5", "F15"},
		{"X", "X5", "G05"},
		{"X", "X6", "E71"},
		{"X", "X6", "F16"},
		{"X", "X6", "G06"},
		{"M", "M3", "F80"},
	}
	bodies := make([]Body, 0, len(rows)+1)
	for _, row := range rows {
		id := CatalogID(row.series, row.name, row.code)
		bodies = append(bodies, Body{
			ID: id, Series: row.series, Name: row.name, Code: row.code,
			Card: id + "/card.webp", Share: id + "/share.webp",
		})
	}
	bodies = append(bodies, Body{
		ID: DefaultID, Series: "", Name: "4 Series", Code: "",
		Card: DefaultID + "/card.webp", Share: DefaultID + "/share.webp",
	})
	return bodies
}

func CatalogID(series, name, code string) string {
	return slug(series) + "__" + slug(name) + "__" + slug(code)
}

func slug(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	var b strings.Builder
	dash := false
	for _, r := range value {
		switch {
		case r >= 'a' && r <= 'z' || r >= '0' && r <= '9':
			b.WriteRune(r)
			dash = false
		default:
			if b.Len() > 0 && !dash {
				b.WriteByte('-')
				dash = true
			}
		}
	}
	return strings.Trim(b.String(), "-")
}
