package telemetry

import (
	"context"
	"net/http"
	"time"

	"checkin/server/internal/domain"
)

// Credentials are decrypted connector settings. Adapters read only the keys
// they need and never log values.
type Credentials map[string]string

// TelematicsConnector is the pluggable provider contract. Implementations must
// return ErrUnconfigured before any network call when required credentials are
// absent.
type TelematicsConnector interface {
	Provider() string
	Fetch(ctx context.Context, credentials Credentials) ([]domain.TelemetryEvent, error)
}

// Registry maps provider names to adapters. A registry is read-only after
// construction and safe for concurrent use.
type Registry struct {
	connectors map[string]TelematicsConnector
}

func NewRegistry(connectors ...TelematicsConnector) *Registry {
	registry := &Registry{connectors: make(map[string]TelematicsConnector, len(connectors))}
	for _, connector := range connectors {
		if connector != nil {
			registry.connectors[connector.Provider()] = connector
		}
	}
	return registry
}

func DefaultRegistry() *Registry {
	client := &http.Client{Timeout: 10 * time.Second}
	return NewRegistry(NewStarLineConnector(client), NewPandoraConnector(client))
}

func (r *Registry) Get(provider string) (TelematicsConnector, bool) {
	if r == nil {
		return nil, false
	}
	connector, ok := r.connectors[provider]
	return connector, ok
}
