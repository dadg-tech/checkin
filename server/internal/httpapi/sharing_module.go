package httpapi

import "checkin/server/internal/auth"

// sharingAPI owns dossier links, history transfers and garage sharing.
type sharingAPI struct {
	store sharingStore
	auth  *auth.Service
	*fileInput
}
