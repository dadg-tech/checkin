package bmwcover

import (
	"crypto/sha256"
	"encoding/hex"
	"slices"
	"strings"
	"testing"
)

func TestMatchVINAndModelYear(t *testing.T) {
	t.Parallel()
	m3Cover := "3__3-series__e46"
	if strings.HasPrefix(vinChassisTSV, "# Supplemental VIN keys only") {
		m3Cover = DefaultID
	}
	cases := []struct {
		name, vin, text string
		want            string
	}{
		{name: "VIN overrides text", vin: "WBA3A9C000A123456", text: "X5 2020", want: "3__3-series__f30-f31"},
		{name: "regional VIN", vin: "X4XJC59000A123456", want: "5__5-series__g30-g31"},
		{name: "M3 E46 VIN depends on archive coverage", vin: "WBSBL93000A123456", want: m3Cover},
		{name: "recognized VIN without pilot cover", vin: "X4XVJ19000A123456", text: "X5 2020", want: DefaultID},
		{name: "non-BMW VIN falls through", vin: "WVGZZZ5NZKW123456", text: "BMW X5 2020", want: "x__x5__g05"},
		{name: "Cyrillic model and year", text: "БМВ Х3 2014", want: "x__x3__f25"},
		{name: "M5 maps to 5 Series", text: "M5 F90", want: "5__5-series__g30-g31"},
		{name: "M340i is 3 Series", text: "M340i 2021", want: "3__3-series__g20-g21"},
		{name: "explicit code beats overlap year", text: "F30 2019", want: "3__3-series__f30-f31"},
		{name: "overlap year rejected", text: "BMW 3 series 2005", want: DefaultID},
		{name: "two generations rejected", text: "E46 G20", want: DefaultID},
		{name: "model without year rejected", text: "BMW X5", want: DefaultID},
		{name: "not BMW", text: "VW Tiguan 2.0 TSI 2018", want: DefaultID},
		{name: "empty", want: DefaultID},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := Match(tc.vin, tc.text, "")
			if got.CatalogID != tc.want {
				t.Fatalf("Match(%q, %q) = %s, want %s", tc.vin, tc.text, got.CatalogID, tc.want)
			}
			if tc.want == DefaultID && got.BodyCode != "" {
				t.Fatalf("default body code = %q", got.BodyCode)
			}
			if tc.want != DefaultID && got.BodyCode == "" {
				t.Fatalf("missing body code for %s", tc.want)
			}
		})
	}
}

func TestApplyPinsCustomAndRestore(t *testing.T) {
	t.Parallel()
	manifest := Pilot()
	auto := State{Name: "BMW X5", Spec: "2020"}
	matched, err := manifest.Apply(auto, nil)
	if err != nil || matched.Source != SourceCatalog || matched.CatalogID != "x__x5__g05" || matched.Pinned {
		t.Fatalf("auto = %+v, err %v", matched, err)
	}
	choice := "5__5-series__g30-g31"
	pinned, err := manifest.Apply(matched, &choice)
	if err != nil || !pinned.Pinned || pinned.CatalogID != choice || pinned.Source != SourceCatalog || pinned.BodyCode != "G30/G31" {
		t.Fatalf("pin = %+v, err %v", pinned, err)
	}
	renamed := pinned
	renamed.Name = "Toyota"
	renamed.Spec = "Camry 2018"
	kept, err := manifest.Apply(renamed, nil)
	if err != nil || kept.CatalogID != choice || !kept.Pinned {
		t.Fatalf("pinned choice changed: %+v", kept)
	}
	withPhoto := kept
	withPhoto.HasPhoto = true
	custom, err := manifest.Apply(withPhoto, nil)
	if err != nil || custom.Source != SourceCustom || custom.CatalogID != choice {
		t.Fatalf("custom = %+v", custom)
	}
	restored := custom
	restored.HasPhoto = false
	again, err := manifest.Apply(restored, nil)
	if err != nil || again.Source != SourceCatalog || again.CatalogID != choice {
		t.Fatalf("restore = %+v", again)
	}
	clear := ""
	unpinned, err := manifest.Apply(again, &clear)
	if err != nil || unpinned.Pinned || unpinned.Source != SourceDefault || unpinned.CatalogID != DefaultID {
		t.Fatalf("clear = %+v", unpinned)
	}
	bad := "nope"
	if _, err = manifest.Apply(auto, &bad); err == nil {
		t.Fatal("expected an unknown catalog id to fail")
	}
}

func TestAssetURLAndPath(t *testing.T) {
	t.Parallel()
	if got := AssetURL("", "5__5-series__g30-g31", "card"); got != "/assets/bmw-covers/v1/5__5-series__g30-g31/card.webp" {
		t.Fatalf("relative url %s", got)
	}
	if got := AssetURL("https://cdn.example/", DefaultID, "share"); got != "https://cdn.example/assets/bmw-covers/v1/"+DefaultID+"/share.webp" {
		t.Fatalf("absolute url %s", got)
	}
	if _, err := FilePath("/data/bmw-covers", "v1", "../secret", "card.webp"); err == nil {
		t.Fatal("traversal was accepted")
	}
	if _, err := FilePath("/data/bmw-covers", "v1", "5__5-series__g30-g31", "other.webp"); err == nil {
		t.Fatal("unexpected file name was accepted")
	}
	got, err := FilePath("/data/bmw-covers", "v1", "5__5-series__g30-g31", "card.webp")
	if err != nil || got != "/data/bmw-covers/v1/5__5-series__g30-g31/card.webp" {
		t.Fatalf("path %s, err %v", got, err)
	}
}

func TestVinChassisTableParity(t *testing.T) {
	t.Parallel()
	table := vinChassisMap()
	keys := make([]string, 0, len(table))
	for k := range table {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	var b strings.Builder
	for _, k := range keys {
		b.WriteString(k)
		b.WriteByte('\t')
		b.WriteString(table[k])
		b.WriteByte('\n')
	}
	sum := sha256.Sum256([]byte(b.String()))
	want := "2baced02e4e438fb8c9462e0d2ad93152e9c663570aea3560ccb79c67304860d"
	if strings.HasPrefix(vinChassisTSV, "# Supplemental VIN keys only") {
		want = "b7c9009377f9432d804c20ca1002a2a5121db413f23a44b4def9e65e292794a0"
	}
	if got := hex.EncodeToString(sum[:]); got != want {
		t.Fatalf("vin chassis sha256 = %s, want %s", got, want)
	}
}
