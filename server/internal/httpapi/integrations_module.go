package httpapi

import (
	"checkin/server/internal/auth"
	"checkin/server/internal/pilot"
	"checkin/server/internal/store"
)

// integrationsAPI owns external links and integrations: automation hooks,
// MCP tokens/uploads, watch, calendar feed, inbound email, club, pilot and
// market handlers.
type integrationsAPI struct {
	*accessGate
	*fileInput
	store                     integrationsStore
	auth                      *auth.Service
	features                  ModuleFeatures
	directory                 []store.ClubService
	partners                  []pilot.Partner
	fuelCheckout              pilot.FuelCheckoutAdapter
	washDay                   func() string
	market                    MarketSource
	inboundEmailDomain        string
	inboundEmailWebhookSecret string
	inboundEmailNotifier      InboundEmailNotifier
	calendarLimit             requestWindowLimiter
}
