package domain

import (
	"sync/atomic"
	"time"
)

// MoscowLocation is the fixed UTC+3 zone used by default and by Moscow-specific rules.
var MoscowLocation = time.FixedZone("MSK", 3*60*60)

var defaultLocation atomic.Pointer[time.Location]

// AppLocation returns the configured application zone, or MoscowLocation by default.
func AppLocation() *time.Location {
	if location := defaultLocation.Load(); location != nil {
		return location
	}
	return MoscowLocation
}

// SetDefaultLocation sets the application zone. Pass nil to use MoscowLocation.
func SetDefaultLocation(location *time.Location) {
	defaultLocation.Store(location)
}

// Now returns the current time in the application zone.
func Now() time.Time {
	return time.Now().In(AppLocation())
}
