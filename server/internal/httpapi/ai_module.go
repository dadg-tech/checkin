package httpapi

import "checkin/server/internal/intake"

// aiAPI owns assistant, advisory, vision and voice handlers. Shared AI access
// checks come from aiAccess; voice admission keeps its own bounded state.
type aiAPI struct {
	*aiAccess
	intake     *intake.Engine
	voiceLimit requestWindowLimiter
	voiceSlots chan struct{}
}
