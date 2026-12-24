package httpapi

import "checkin/server/internal/reminders"

// maintenanceAPI owns maintenance schedules, service history, parts, issues,
// inspections, warranties, tires, templates and workshops.
type maintenanceAPI struct {
	carPresenter
	*fileInput
	*aiAccess
	store     maintenanceStore
	reminders *reminders.Service
}
