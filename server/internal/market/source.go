package market

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"math"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"checkin/server/internal/domain"
)

const (
	origin         = "https://cenamashin.ru"
	maxSafeKopecks = 1<<53 - 1
)

var (
	ErrNoData   = errors.New("no matching used car offers")
	errFormat   = errors.New("unexpected market page format")
	modelID     = regexp.MustCompile(`^[a-z0-9_-]+/[a-z0-9_-]+$`)
	catalogLink = regexp.MustCompile(`<a\s+href="/cena/([a-z0-9_-]+)(/[a-z0-9_-]+)?"[^>]*>([^<]+)</a>`)
	priceSeries = regexp.MustCompile(`name\s*:\s*"Цена"\s*,\s*data\s*:\s*`)
	countSeries = regexp.MustCompile(`name\s*:\s*"Машин"\s*,\s*data\s*:\s*`)
)

type Model struct {
	ID   string `json:"id"`
	Make string `json:"make"`
	Name string `json:"name"`
}

type Point struct {
	Month        string `json:"month"`
	PriceKopecks int64  `json:"priceKopecks"`
	ListingCount int    `json:"listingCount"`
}

type Client struct {
	http    *http.Client
	mu      sync.Mutex
	models  []Model
	expires time.Time
}

func NewClient() *Client {
	return &Client{http: &http.Client{
		Timeout:       5 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

func (c *Client) get(ctx context.Context, url string) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return "", err
	}
	res, err := c.http.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusNotFound {
		return "", ErrNoData
	}
	if res.StatusCode == http.StatusMovedPermanently && res.Header.Get("Location") == url[:strings.LastIndex(url, "/")] {
		return "", ErrNoData
	}
	if res.StatusCode != http.StatusOK {
		return "", fmt.Errorf("market source: %s", res.Status)
	}
	const limit = 1 << 20
	b, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil {
		return "", err
	}
	if len(b) > limit {
		return "", errFormat
	}
	return string(b), nil
}

func (c *Client) Models(ctx context.Context) ([]Model, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if time.Now().Before(c.expires) {
		return c.models, nil
	}
	page, err := c.get(ctx, origin+"/")
	if err != nil {
		return nil, err
	}
	models, err := parseModels(page)
	if err != nil {
		return nil, err
	}
	c.models = models
	c.expires = time.Now().Add(24 * time.Hour)
	return models, nil
}

func parseModels(page string) ([]Model, error) {
	links := catalogLink.FindAllStringSubmatch(page, -1)
	makes := make(map[string]string)
	for _, link := range links {
		if link[2] == "" {
			makes[link[1]] = html.UnescapeString(link[3])
		}
	}
	var models []Model
	seen := make(map[string]bool)
	for _, link := range links {
		id, makeName := link[1]+link[2], makes[link[1]]
		name, ok := strings.CutPrefix(html.UnescapeString(link[3]), "Цена "+makeName+" ")
		if !ok || link[2] == "" || makeName == "" || name == "" || seen[id] {
			continue
		}
		models = append(models, Model{id, makeName, name})
		seen[id] = true
	}
	if len(models) == 0 {
		return nil, errFormat
	}
	slices.SortFunc(models, func(a, b Model) int {
		return cmp.Or(cmp.Compare(a.Make, b.Make), cmp.Compare(a.Name, b.Name))
	})
	return models, nil
}

func SourceURL(id string, year int) string {
	return origin + "/cena/" + id + "/" + strconv.Itoa(year)
}

func (c *Client) History(ctx context.Context, id string, year int) ([]Point, error) {
	if !modelID.MatchString(id) {
		return nil, ErrNoData
	}
	url := SourceURL(id, year)
	page, err := c.get(ctx, url)
	if err != nil {
		return nil, err
	}
	return parseHistory(page, url, year, time.Now())
}

func readSeries(page string, marker *regexp.Regexp) (map[string]int64, error) {
	loc := marker.FindStringIndex(page)
	if loc == nil {
		return nil, errFormat
	}
	var pairs [][]int64
	if err := json.NewDecoder(strings.NewReader(page[loc[1]:])).Decode(&pairs); err != nil || pairs == nil {
		return nil, errFormat
	}
	series := make(map[string]int64, len(pairs))
	for _, pair := range pairs {
		if len(pair) != 2 {
			return nil, errFormat
		}
		month := time.UnixMilli(pair[0]).In(domain.MoscowLocation).Format("2006-01")
		if _, ok := series[month]; ok {
			return nil, errFormat
		}
		series[month] = pair[1]
	}
	return series, nil
}

func parseHistory(page, url string, year int, now time.Time) ([]Point, error) {
	if !strings.Contains(page, `rel="canonical" href="`+url+`"`) {
		return nil, errFormat
	}
	prices, err := readSeries(page, priceSeries)
	if err != nil {
		return nil, err
	}
	counts, err := readSeries(page, countSeries)
	if err != nil {
		return nil, err
	}
	now = now.In(domain.MoscowLocation)
	end := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, domain.MoscowLocation)
	var points []Point
	for i := 12; i > 0; i-- {
		date := end.AddDate(0, -i, 0)
		if date.Year() <= year {
			continue
		}
		month := date.Format("2006-01")
		price, count := prices[month], counts[month]
		if price > 0 && price <= maxSafeKopecks/100 && count > 0 && count <= math.MaxInt32 {
			points = append(points, Point{month, price * 100, int(count)})
		}
	}
	if len(points) == 0 {
		return nil, ErrNoData
	}
	return points, nil
}
