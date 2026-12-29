package httpapi

import (
	"checkin/server/internal/domain"
	"checkin/server/internal/fines"
	"checkin/server/internal/reminders"
)

// maintenanceAPI owns maintenance schedules, service history, parts, issues,
// inspections, warranties, tires, templates and workshops.
type maintenanceAPI struct {
	carPresenter
	*fileInput
	*aiAccess
	store            maintenanceStore
	reminders        *reminders.Service
	fineProvider     fines.Provider
	forFines         func(domain.CarScope) finesTaxStore
	forPartsCompare  func(domain.CarScope) partsCompareStore
	forTemplateApply func(domain.CarScope) maintenanceTemplateApplyStore
	forTireTracking  func(domain.CarScope) tireTrackingStore
}
