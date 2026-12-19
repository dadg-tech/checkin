package weather

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

type Client struct {
	key  string
	http *http.Client
}

func NewClient(key string) *Client {
	return &Client{key: strings.TrimSpace(key), http: &http.Client{Timeout: 8 * time.Second}}
}

func (c *Client) Enabled() bool { return c.key != "" }

type Daily struct {
	Dates         []string   `json:"time"`
	Min           []*float64 `json:"temperature_2m_min"`
	Precipitation []*int     `json:"precipitation_probability_max"`
}

func (c *Client) daily(ctx context.Context, city City, fields string) (Daily, error) {
	if !c.Enabled() {
		return Daily{}, errors.New("Open-Meteo disabled")
	}
	query := url.Values{
		"latitude": {city.Latitude}, "longitude": {city.Longitude}, "timezone": {city.Timezone},
		"daily": {fields}, "forecast_days": {"7"}, "apikey": {c.key},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://customer-api.open-meteo.com/v1/forecast?"+query.Encode(), nil)
	if err != nil {
		return Daily{}, errors.New("invalid Open-Meteo request")
	}
	resp, err := c.http.Do(req)
	if err != nil {
		// Transport errors can contain the API key in the request URL.
		return Daily{}, errors.New("Open-Meteo request failed")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return Daily{}, errors.New("Open-Meteo returned an unsuccessful status")
	}
	var forecast struct {
		Daily Daily `json:"daily"`
	}
	err = json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&forecast)
	return forecast.Daily, err
}

func (c *Client) Precipitation(ctx context.Context, city City) (Daily, error) {
	return c.daily(ctx, city, "precipitation_probability_max")
}
