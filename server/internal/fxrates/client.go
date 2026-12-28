package fxrates

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	DefaultCBRURL = "https://www.cbr.ru/scripts/XML_daily.asp"
	DefaultECBURL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml"
)

// Source fetches official rates. Implementations may fail offline; callers
// fall back to the database cache.
type Source interface {
	FetchCBR(ctx context.Context, date string) ([]Quote, error)
	FetchECB(ctx context.Context) ([]Quote, error)
}

// Client fetches CBR and ECB XML over HTTP with a bounded timeout and body.
type Client struct {
	HTTP   *http.Client
	CBRURL string
	ECBURL string
}

func NewClient() *Client {
	return &Client{
		HTTP:   &http.Client{Timeout: 8 * time.Second},
		CBRURL: DefaultCBRURL,
		ECBURL: DefaultECBURL,
	}
}

func (c *Client) FetchCBR(ctx context.Context, date string) ([]Quote, error) {
	parsed, err := time.Parse("2006-01-02", date)
	if err != nil {
		return nil, fmt.Errorf("cbr date: %w", err)
	}
	endpoint := c.cbrURL()
	separator := "?"
	if strings.Contains(endpoint, "?") {
		separator = "&"
	}
	endpoint += separator + "date_req=" + url.QueryEscape(parsed.Format("02/01/2006"))
	body, err := c.get(ctx, endpoint)
	if err != nil {
		return nil, fmt.Errorf("cbr: %w", err)
	}
	return ParseCBR(bytes.NewReader(body), date)
}

func (c *Client) FetchECB(ctx context.Context) ([]Quote, error) {
	body, err := c.get(ctx, c.ecbURL())
	if err != nil {
		return nil, fmt.Errorf("ecb: %w", err)
	}
	return ParseECB(bytes.NewReader(body))
}

func (c *Client) cbrURL() string {
	if c == nil || strings.TrimSpace(c.CBRURL) == "" {
		return DefaultCBRURL
	}
	return strings.TrimSpace(c.CBRURL)
}

func (c *Client) ecbURL() string {
	if c == nil || strings.TrimSpace(c.ECBURL) == "" {
		return DefaultECBURL
	}
	return strings.TrimSpace(c.ECBURL)
}

func (c *Client) httpClient() *http.Client {
	if c != nil && c.HTTP != nil {
		return c.HTTP
	}
	return &http.Client{Timeout: 8 * time.Second}
}

func (c *Client) get(ctx context.Context, endpoint string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	resp, err := c.httpClient().Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("status %d", resp.StatusCode)
	}
	return io.ReadAll(io.LimitReader(resp.Body, maxBodyBytes))
}
