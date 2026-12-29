// Package fines defines the pluggable external fine and toll source contract.
// The default manual provider makes no external calls and needs no API keys.
package fines

import (
	"context"

	"checkin/server/internal/domain"
)

type Query struct {
	CarID domain.CarID
	VIN   string
	Plate string
}

type ExternalFine struct {
	Kind                  domain.FineKind
	UIN                   string
	AmountKopecks         domain.Kopecks
	DiscountAmountKopecks *domain.Kopecks
	DiscountUntil         *string
	IssuedOn              string
	Notes                 string
}

// Provider fetches new fines or tolls for one car. Implementations must only
// read and normalize remote data; the store validates and deduplicates records.
type Provider interface {
	Name() string
	Enabled() bool
	Fetch(ctx context.Context, query Query) ([]ExternalFine, error)
}

// ManualProvider is the zero-key default: records come from the user directly.
type ManualProvider struct{}

func (ManualProvider) Name() string  { return "manual" }
func (ManualProvider) Enabled() bool { return false }
func (ManualProvider) Fetch(context.Context, Query) ([]ExternalFine, error) {
	return nil, nil
}

// Default returns the manual provider used when no external integration is configured.
func Default() Provider { return ManualProvider{} }
