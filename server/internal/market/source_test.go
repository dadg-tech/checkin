package market

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
	"time"
)

func TestModels(t *testing.T) {
	t.Parallel()
	page := `<a href="/cena/vaz/vesta">Цена ВАЗ (Лада) Vesta</a>
        <a href="/cena/vaz" class="marks">ВАЗ (Лада)</a>
        <a href="/cena/kia">Kia</a>
        <a href="/cena/kia/rio">Цена Kia Rio</a>
        <a href="/cena/kia/rio?reviews">Отзывы</a>
        <a href="/cena/kia/rio" style="font-weight:bold">Цена Kia Rio</a>`
	got, err := parseModels(page)
	want := []Model{{"kia/rio", "Kia", "Rio"}, {"vaz/vesta", "ВАЗ (Лада)", "Vesta"}}
	if err != nil || !slices.Equal(got, want) {
		t.Fatalf("models: %v, %v", got, err)
	}
	if _, err := parseModels("unexpected HTML"); err == nil {
		t.Fatal("missing catalog should be a source error")
	}
}

func TestHistory(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 12, 0, 0, 0, 0, time.UTC)
	url := SourceURL("kia/rio", 2018)
	header := `<link rel="canonical" href="` + url + `">`
	page := header + `name : "Цена", data : [[1735689600000,10],[1767225600000,1000000],[1769904000000,0],[1772323200000,950000],[1775001600000,950000],[1796083200000,900000]],
        name : "Машин", data : [[1735689600000,1],[1769904000000,25],[1772323200000,18],[1767225600000,20],[1796083200000,24]]`
	got, err := parseHistory(page, url, 2018, now)
	want := []Point{{"2026-01", 100000000, 20}, {"2026-03", 95000000, 18}}
	if err != nil || !slices.Equal(got, want) {
		t.Fatalf("monthly prices: %v, %v", got, err)
	}
	for _, bad := range []string{header, header + `name:"Цена",data: [[123,1]]`, header + `name:"Цена",data: [[123,1.2]],name:"Машин",data: []`} {
		if _, err := parseHistory(bad, url, 2018, now); err == nil || errors.Is(err, ErrNoData) {
			t.Fatalf("unexpected response should fail closed: %s", bad)
		}
	}
	if _, err := parseHistory(page, SourceURL("kia/rio", 2019), 2019, now); err == nil {
		t.Fatal("accepted wrong year")
	}
	if _, err := parseHistory(header+`name:"Цена",data: [],name:"Машин",data: []`, url, 2018, now); !errors.Is(err, ErrNoData) {
		t.Fatalf("empty history: %v", err)
	}
}

func TestHistoryFiltersProductionYearAndInvalidPrices(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 3, 10, 0, 0, 0, 0, time.UTC)
	url := SourceURL("kia/rio", 2025)
	page := fmt.Sprintf(`<link rel="canonical" href="%s">
        name:"Цена",data:[[1764547200000,9],[1767214800000,123],[1769904000000,9223372036854775807]],
        name:"Машин",data:[[1764547200000,8],[1767214800000,6],[1769904000000,5]]`, url)
	got, err := parseHistory(page, url, 2025, now)
	if err != nil || !slices.Equal(got, []Point{{"2026-01", 12300, 6}}) {
		t.Fatalf("want only January in Moscow time: %v, %v", got, err)
	}
}

func TestSourceDoesNotFollowRedirects(t *testing.T) {
	t.Parallel()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/cena/kia/rio/1995" {
			http.Redirect(w, r, "http://"+r.Host+"/cena/kia/rio", http.StatusMovedPermanently)
			return
		}
		if r.URL.Path != "/" {
			t.Error("followed redirect")
		}
		http.Redirect(w, r, "/other", http.StatusFound)
	}))
	defer server.Close()
	if _, err := NewClient().get(t.Context(), server.URL+"/cena/kia/rio/1995"); !errors.Is(err, ErrNoData) {
		t.Fatalf("expected no data for unavailable year, got %v", err)
	}
	if _, err := NewClient().get(context.Background(), server.URL); err == nil {
		t.Fatal("expected redirect to fail")
	}
}
