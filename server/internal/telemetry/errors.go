package telemetry

import "errors"

var (
	// ErrKeyMissing means credential encryption is not configured.
	ErrKeyMissing = errors.New("telemetry credential key is not configured")
	// ErrInvalidKey means the configured key is not 32 bytes.
	ErrInvalidKey = errors.New("telemetry credential key must be 32 bytes")
	// ErrCiphertextInvalid means a stored credential blob cannot be decrypted.
	ErrCiphertextInvalid = errors.New("telemetry credentials ciphertext is invalid")
	// ErrUnconfigured means a connector lacks required credentials.
	ErrUnconfigured = errors.New("telemetry connector is not configured")
	// ErrProviderNotConfigured means no verified provider bridge endpoint is configured.
	ErrProviderNotConfigured = errors.New("telemetry provider bridge endpoint is not configured")
	// ErrUnsafeEndpoint means a configured bridge endpoint failed SSRF or HTTPS validation.
	ErrUnsafeEndpoint = errors.New("telemetry provider endpoint is not allowed")
	// ErrUnsupportedProvider means no adapter can synchronize this provider.
	ErrUnsupportedProvider = errors.New("telemetry provider does not support synchronization")
	// ErrFetchFailed covers network and non-2xx responses from a provider.
	ErrFetchFailed = errors.New("telemetry provider request failed")
	// ErrInvalidResponse covers malformed provider payloads.
	ErrInvalidResponse = errors.New("telemetry provider response is invalid")
)
