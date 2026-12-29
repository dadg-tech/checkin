package main

import (
	"context"
	"log/slog"
	"time"

	"checkin/server/internal/store"
)

func runAnalyticsRetention(ctx context.Context, repo *store.OpsRepo) {
	ticker := time.NewTicker(24 * time.Hour)
	defer ticker.Stop()
	for ctx.Err() == nil {
		if _, err := repo.PruneAnalyticsRetention(ctx, time.Now()); err != nil && ctx.Err() == nil {
			slog.Warn("prune analytics retention", "error", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
