package weather

import (
	"context"
	"log/slog"
	"slices"
	"sync"
	"time"
)

const pollInterval = 3 * time.Hour

type cachedForecast struct {
	daily     Daily
	fetchedAt time.Time
}

type Cache struct {
	client    *Client
	mu        sync.RWMutex
	forecasts map[string]cachedForecast
}

func NewCache(client *Client) *Cache { return &Cache{client: client} }

func (c *Cache) Forecast(code string, now time.Time) Daily {
	c.mu.RLock()
	defer c.mu.RUnlock()
	entry := c.forecasts[code]
	if entry.fetchedAt.IsZero() || now.Sub(entry.fetchedAt) >= 2*pollInterval {
		return Daily{}
	}
	return entry.daily
}

func (c *Cache) Run(ctx context.Context, activeCities func(context.Context) ([]string, error), wake func(context.Context, string) error) {
	if !c.client.Enabled() {
		return
	}
	ticker := time.NewTicker(pollInterval)
	defer ticker.Stop()
	for {
		c.refresh(ctx, activeCities, wake)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (c *Cache) refresh(ctx context.Context, activeCities func(context.Context) ([]string, error), wake func(context.Context, string) error) {
	codes, err := activeCities(ctx)
	if err != nil {
		slog.Warn("list active weather cities", "error", err)
		return
	}
	c.mu.Lock()
	for code := range c.forecasts {
		if !slices.Contains(codes, code) {
			delete(c.forecasts, code)
		}
	}
	c.mu.Unlock()

	seen := make(map[string]bool, len(codes))
	for _, code := range codes {
		city, ok := Lookup(code)
		if !ok || seen[code] || ctx.Err() != nil {
			continue
		}
		seen[code] = true
		daily, err := c.client.daily(ctx, city, "temperature_2m_min")
		if err != nil || len(daily.Dates) == 0 || len(daily.Dates) != len(daily.Min) {
			slog.Warn("weather forecast unavailable", "city", code)
			continue
		}
		c.mu.Lock()
		if c.forecasts == nil {
			c.forecasts = make(map[string]cachedForecast)
		}
		c.forecasts[code] = cachedForecast{daily: daily, fetchedAt: time.Now()}
		c.mu.Unlock()
		if err := wake(ctx, code); err != nil {
			slog.Warn("wake weather reminders", "error", err)
		}
	}
}
