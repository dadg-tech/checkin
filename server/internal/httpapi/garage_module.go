package httpapi

import (
	"checkin/server/internal/auth"
	"checkin/server/internal/bmwcover"
)

// garageAPI owns vehicle profiles, photos, covers, parking, symptoms,
// attachments, telemetry, trips and history.
type garageAPI struct {
	carPresenter
	*fileInput
	*aiAccess
	*accessGate
	store     garageStore
	auth      *auth.Service
	coversDir string
	manifest  bmwcover.Manifest
}
