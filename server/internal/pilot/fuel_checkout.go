package pilot

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"strings"
	"unicode"
	"unicode/utf8"

	"checkin/server/internal/domain"
)

const (
	FuelCheckoutSandboxProvider = "benzuber_sandbox"

	FuelCheckoutStatusPending    = "pending"
	FuelCheckoutStatusAuthorized = "authorized"
	FuelCheckoutStatusDispensing = "dispensing"
	FuelCheckoutStatusCompleted  = "completed"
	FuelCheckoutStatusPartial    = "partial"
	FuelCheckoutStatusCancelled  = "cancelled"
	FuelCheckoutStatusFailed     = "failed"
)

var (
	// ErrFuelCheckoutConflict means a provider observation disagrees with an
	// order that already settled or with the provider's fixed identity.
	ErrFuelCheckoutConflict = errors.New("pilot: fuel checkout conflict")
	// ErrFuelCheckoutUnavailable reports an adapter failure that may be retried.
	ErrFuelCheckoutUnavailable = errors.New("pilot: fuel checkout unavailable")
)

// FuelCheckoutOrder is one provider fuel order bound to a car and owner.
// IdempotencyKey is local only; the provider identity is (Provider, ExternalOrderID).
type FuelCheckoutOrder struct {
	ID                int64  `json:"id"`
	CarID             int64  `json:"carId"`
	UserID            int64  `json:"-"`
	Provider          string `json:"provider"`
	ExternalOrderID   string `json:"externalOrderId"`
	IdempotencyKey    string `json:"-"`
	Status            string `json:"status"`
	AuthorizedMinor   int64  `json:"authorizedMinor"`
	SettledMinor      int64  `json:"settledMinor"`
	VolumeML          int64  `json:"volumeMl"`
	RequestedVolumeML *int64 `json:"-"`
	FuelGrade         string `json:"fuelGrade"`
	StationName       string `json:"stationName"`
	OFDFiscalKey      string `json:"ofdFiscalKey,omitempty"`
	LinkedExpenseID   *int64 `json:"linkedExpenseId,omitempty"`
	CreatedAt         string `json:"createdAt"`
	UpdatedAt         string `json:"updatedAt"`
}

// FuelCheckoutInit starts a provider checkout session and places a payment hold.
type FuelCheckoutInit struct {
	Provider        string `json:"provider,omitempty"`
	StationName     string `json:"stationName"`
	FuelGrade       string `json:"fuelGrade"`
	AuthorizedMinor int64  `json:"authorizedMinor"`
	VolumeML        int64  `json:"volumeMl"`
}

// FuelCheckoutObservation is the provider's current view of an order. Amounts
// are integer minor units (kopecks), volume is milliliters.
type FuelCheckoutObservation struct {
	Status       string `json:"status"`
	SettledMinor int64  `json:"settledMinor"`
	VolumeML     int64  `json:"volumeMl"`
	OFDFiscalKey string `json:"ofdFiscalKey,omitempty"`
}

type FuelCheckoutInitResult struct {
	ExternalOrderID string
	Status          string
}

// FuelCheckoutAdapter isolates the pilot from the vendor API. The sandbox
// adapter is the only implementation until partner eligibility is confirmed.
type FuelCheckoutAdapter interface {
	Provider() string
	Init(ctx context.Context, key string, input FuelCheckoutInit) (FuelCheckoutInitResult, error)
	Reconcile(ctx context.Context, order FuelCheckoutOrder, observation *FuelCheckoutObservation) (FuelCheckoutObservation, error)
}

func ValidFuelCheckoutStatus(status string) bool {
	switch status {
	case FuelCheckoutStatusPending, FuelCheckoutStatusAuthorized, FuelCheckoutStatusDispensing,
		FuelCheckoutStatusCompleted, FuelCheckoutStatusPartial, FuelCheckoutStatusCancelled, FuelCheckoutStatusFailed:
		return true
	}
	return false
}

func IsTerminalFuelCheckout(status string) bool {
	switch status {
	case FuelCheckoutStatusCompleted, FuelCheckoutStatusPartial, FuelCheckoutStatusCancelled, FuelCheckoutStatusFailed:
		return true
	}
	return false
}

// FuelCheckoutStatusRank orders valid checkout statuses by lifecycle progress.
func FuelCheckoutStatusRank(status string) int {
	switch status {
	case FuelCheckoutStatusPending:
		return 0
	case FuelCheckoutStatusAuthorized:
		return 1
	case FuelCheckoutStatusDispensing:
		return 2
	}
	if IsTerminalFuelCheckout(status) {
		return 3
	}
	return -1
}

// FuelCheckoutLogsExpense is true only for settled fuel that produced a fill-up.
func FuelCheckoutLogsExpense(status string) bool {
	return status == FuelCheckoutStatusCompleted || status == FuelCheckoutStatusPartial
}

func fuelCheckoutValidation(field, message string) error {
	return &domain.ValidationError{Field: field, Message: message}
}

func hasControl(value string) bool {
	return strings.IndexFunc(value, unicode.IsControl) >= 0
}

// NormalizeFuelCheckoutInit trims, defaults the provider and validates the
// request before any provider call.
func NormalizeFuelCheckoutInit(in *FuelCheckoutInit, provider string) error {
	in.Provider = strings.TrimSpace(in.Provider)
	if in.Provider == "" {
		in.Provider = provider
	}
	if in.Provider != provider {
		return fuelCheckoutValidation("provider", "This fuel checkout provider is not available.")
	}
	in.StationName = strings.TrimSpace(in.StationName)
	in.FuelGrade = strings.TrimSpace(in.FuelGrade)
	if in.StationName == "" || utf8.RuneCountInString(in.StationName) > 120 || hasControl(in.StationName) {
		return fuelCheckoutValidation("stationName", "Specify a station name up to 120 characters.")
	}
	if in.FuelGrade == "" || utf8.RuneCountInString(in.FuelGrade) > 40 || hasControl(in.FuelGrade) {
		return fuelCheckoutValidation("fuelGrade", "Specify a fuel grade up to 40 characters.")
	}
	if in.AuthorizedMinor <= 0 || in.AuthorizedMinor > int64(domain.MaxExpectedAmountKopecks) {
		return fuelCheckoutValidation("authorizedMinor", "Specify a positive hold amount within the allowed range.")
	}
	if in.VolumeML <= 0 || in.VolumeML > 1_000_000 {
		return fuelCheckoutValidation("volumeMl", "Specify a positive volume up to 1,000,000 ml.")
	}
	return nil
}

// NormalizeFuelCheckoutObservation validates an observation against the order.
// Repeated observations of an already terminal order are idempotent; changing
// a settled result conflicts instead of rewriting history.
func NormalizeFuelCheckoutObservation(order FuelCheckoutOrder, obs *FuelCheckoutObservation) error {
	obs.Status = strings.TrimSpace(obs.Status)
	obs.OFDFiscalKey = strings.TrimSpace(obs.OFDFiscalKey)
	if !ValidFuelCheckoutStatus(obs.Status) {
		return fuelCheckoutValidation("status", "Unknown fuel checkout status.")
	}
	if len(obs.OFDFiscalKey) > 120 || hasControl(obs.OFDFiscalKey) {
		return fuelCheckoutValidation("ofdFiscalKey", "Invalid OFD fiscal key.")
	}
	if obs.SettledMinor < 0 || obs.VolumeML < 0 {
		return fuelCheckoutValidation("settledMinor", "Settled amount and volume cannot be negative.")
	}
	if IsTerminalFuelCheckout(order.Status) {
		if obs.Status != order.Status {
			return ErrFuelCheckoutConflict
		}
		if FuelCheckoutLogsExpense(order.Status) &&
			(obs.SettledMinor != order.SettledMinor || obs.VolumeML != order.VolumeML || obs.OFDFiscalKey != order.OFDFiscalKey) {
			return ErrFuelCheckoutConflict
		}
		return nil
	}
	if IsTerminalFuelCheckout(obs.Status) {
		if obs.Status == FuelCheckoutStatusCompleted || obs.Status == FuelCheckoutStatusPartial {
			if obs.SettledMinor <= 0 || obs.SettledMinor > order.AuthorizedMinor {
				return fuelCheckoutValidation("settledMinor", "Settled amount must not exceed the authorized hold.")
			}
			if obs.VolumeML <= 0 || obs.VolumeML > 1_000_000 {
				return fuelCheckoutValidation("volumeMl", "Specify the dispensed volume up to 1,000,000 ml.")
			}
		} else {
			obs.SettledMinor = 0
			obs.VolumeML = 0
			obs.OFDFiscalKey = ""
		}
	}
	return nil
}

// SandboxFuelCheckout simulates the Benzuber WebView checkout lifecycle
// without network access. Reconcile accepts an explicit observation so tests
// and manual sandbox runs can exercise partial, cancelled and failed orders;
// without one it settles the authorized amount as a completed fill-up.
type SandboxFuelCheckout struct{}

func NewSandboxFuelCheckout() *SandboxFuelCheckout {
	return &SandboxFuelCheckout{}
}

func (s *SandboxFuelCheckout) Provider() string {
	return FuelCheckoutSandboxProvider
}

func (s *SandboxFuelCheckout) Init(_ context.Context, _ string, _ FuelCheckoutInit) (FuelCheckoutInitResult, error) {
	var nonce [16]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return FuelCheckoutInitResult{}, err
	}
	return FuelCheckoutInitResult{
		ExternalOrderID: "sbx-" + hex.EncodeToString(nonce[:]),
		Status:          FuelCheckoutStatusAuthorized,
	}, nil
}

func (s *SandboxFuelCheckout) Reconcile(_ context.Context, order FuelCheckoutOrder, observation *FuelCheckoutObservation) (FuelCheckoutObservation, error) {
	if observation != nil {
		return *observation, nil
	}
	if IsTerminalFuelCheckout(order.Status) {
		return FuelCheckoutObservation{
			Status:       order.Status,
			SettledMinor: order.SettledMinor,
			VolumeML:     order.VolumeML,
			OFDFiscalKey: order.OFDFiscalKey,
		}, nil
	}
	fiscal := "sbx-ofd-" + order.ExternalOrderID
	if len(fiscal) > 120 {
		fiscal = fiscal[:120]
	}
	return FuelCheckoutObservation{
		Status:       FuelCheckoutStatusCompleted,
		SettledMinor: order.AuthorizedMinor,
		VolumeML:     order.VolumeML,
		OFDFiscalKey: fiscal,
	}, nil
}
