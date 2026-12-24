package httpapi

import (
	"checkin/server/internal/ai"
	"checkin/server/internal/store"
)

// authAPI owns login, session, access refresh and family handlers. It embeds
// the shared access gate for write admission checks.
type authAPI struct {
	*accessGate
	store       authStore
	ai          *ai.Service
	features    ModuleFeatures
	shopLinks   ShopLinksConfig
	invitations *store.Invitations
}
