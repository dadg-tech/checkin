package webhooks

import "checkin/server/internal/outbound"

var (
	ErrUnsafeURL      = outbound.ErrUnsafeURL
	ErrBlockedAddress = outbound.ErrBlockedAddress
	ErrUnsafeRedirect = outbound.ErrUnsafeRedirect
)

type Resolver = outbound.Resolver
