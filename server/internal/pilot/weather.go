package pilot

import (
	"context"
	"sync"
	"time"

	"checkin/server/internal/weather"
)

// The forecast is shared by all garages. No account or car data leaves the server.
type Forecast struct {
	mu  sync.RWMutex
	day string
}

func (f *Forecast) WashDay() string {
	f.mu.RLock()
	defer f.mu.RUnlock()
	if f.day < Now()[:10] {
		return ""
	}
	return f.day
}

func (f *Forecast) Run(ctx context.Context, client *weather.Client) {
	if client == nil || !client.Enabled() {
		return
	}
	ticker := time.NewTicker(3 * time.Hour)
	defer ticker.Stop()
	city, _ := weather.Lookup("kazan")
	for {
		day := ""
		if daily, err := client.Precipitation(ctx, city); err == nil {
			day = firstDryDay(daily, Now()[:10])
		}
		f.mu.Lock()
		f.day = day
		f.mu.Unlock()
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func firstDryDay(d weather.Daily, today string) string {
	if len(d.Dates) != len(d.Precipitation) {
		return ""
	}
	dry := func(p *int) bool { return p != nil && *p >= 0 && *p < 30 }
	for i := 0; i+1 < len(d.Dates); i++ {
		date, err := time.Parse(time.DateOnly, d.Dates[i])
		if err == nil && d.Dates[i] >= today && date.AddDate(0, 0, 1).Format(time.DateOnly) == d.Dates[i+1] && dry(d.Precipitation[i]) && dry(d.Precipitation[i+1]) {
			return d.Dates[i]
		}
	}
	return ""
}
