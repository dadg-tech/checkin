package telemetry

import (
	"context"
	"errors"

	"checkin/server/internal/domain"
)

// IngestFunc persists one event through the existing telemetry ingest path so
// domain validation and odometer reading invariants stay authoritative.
type IngestFunc func(ctx context.Context, event domain.TelemetryEvent) (*domain.StoredTelemetryEvent, bool, error)

type SyncResult struct {
	Fetched int
	Created int
}

// Sync fetches provider events and ingests each one. The first ingest failure
// stops the run and is returned unchanged so validation errors remain typed.
func Sync(ctx context.Context, connector TelematicsConnector, credentials Credentials, ingest IngestFunc) (SyncResult, error) {
	if connector == nil {
		return SyncResult{}, ErrUnsupportedProvider
	}
	if ingest == nil {
		return SyncResult{}, errors.New("telemetry ingest is not configured")
	}
	events, err := connector.Fetch(ctx, credentials)
	if err != nil {
		return SyncResult{}, err
	}
	result := SyncResult{Fetched: len(events)}
	for _, event := range events {
		_, created, err := ingest(ctx, event)
		if err != nil {
			return result, err
		}
		if created {
			result.Created++
		}
	}
	return result, nil
}
