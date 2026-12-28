package webhooks

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"time"
)

var (
	ErrUnsafeURL      = errors.New("webhooks: unsafe URL")
	ErrBlockedAddress = errors.New("webhooks: destination address is blocked")
	ErrUnsafeRedirect = errors.New("webhooks: redirects are not allowed")
)

// Resolver injects DNS resolution for tests and dial-time SSRF checks.
type Resolver func(ctx context.Context, host string) ([]netip.Addr, error)

var blockedPrefixes = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),       // "this network"
	netip.MustParsePrefix("100.64.0.0/10"),   // carrier-grade NAT, includes 100.100.100.200
	netip.MustParsePrefix("192.0.0.0/24"),    // IETF protocol assignments, includes 192.0.0.192
	netip.MustParsePrefix("192.0.2.0/24"),    // documentation
	netip.MustParsePrefix("198.51.100.0/24"), // documentation
	netip.MustParsePrefix("203.0.113.0/24"),  // documentation
	netip.MustParsePrefix("240.0.0.0/4"),     // reserved
	netip.MustParsePrefix("2001:db8::/32"),   // documentation
}

// IsBlockedAddr rejects loopback, RFC1918/ULA, link-local (including cloud
// metadata 169.254.169.254), multicast, unspecified and other non-public ranges.
func IsBlockedAddr(addr netip.Addr) bool {
	addr = addr.Unmap()
	if !addr.IsValid() || !addr.IsGlobalUnicast() || addr.IsPrivate() || addr.IsLoopback() ||
		addr.IsLinkLocalUnicast() || addr.IsLinkLocalMulticast() || addr.IsUnspecified() || addr.IsMulticast() {
		return true
	}
	for _, prefix := range blockedPrefixes {
		if prefix.Contains(addr) {
			return true
		}
	}
	return false
}

func defaultResolver(ctx context.Context, host string) ([]netip.Addr, error) {
	return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
}

func resolveHost(ctx context.Context, host string, resolver Resolver) ([]netip.Addr, error) {
	if addr, err := netip.ParseAddr(host); err == nil {
		return []netip.Addr{addr}, nil
	}
	if resolver == nil {
		resolver = defaultResolver
	}
	return resolver(ctx, host)
}

// ValidateURL requires an explicit public HTTPS endpoint without credentials or
// fragment. Hostnames are re-validated at dial time so DNS rebinding cannot
// reach a private address after creation.
func ValidateURL(raw string) (*url.URL, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > 2048 {
		return nil, ErrUnsafeURL
	}
	if strings.ContainsAny(raw, "\\\r\n\t") || strings.IndexFunc(raw, func(r rune) bool { return r <= 0x20 || r == 0x7f }) >= 0 {
		return nil, ErrUnsafeURL
	}
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || u.User != nil || u.Fragment != "" {
		return nil, ErrUnsafeURL
	}
	if strings.ToLower(u.Scheme) != "https" {
		return nil, ErrUnsafeURL
	}
	u.Scheme = "https"
	if port := u.Port(); port != "" {
		n, err := strconv.Atoi(port)
		if err != nil || n < 1 || n > 65535 {
			return nil, ErrUnsafeURL
		}
	}
	host := strings.ToLower(u.Hostname())
	if host == "localhost" || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".local") || strings.Contains(host, "%") {
		return nil, ErrUnsafeURL
	}
	if addr, err := netip.ParseAddr(host); err == nil && IsBlockedAddr(addr) {
		return nil, ErrBlockedAddress
	}
	return u, nil
}

func dialPublic(ctx context.Context, network, addr string, resolver Resolver, dialer *net.Dialer) (net.Conn, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	addrs, err := resolveHost(ctx, host, resolver)
	if err != nil {
		return nil, err
	}
	if len(addrs) == 0 {
		return nil, ErrBlockedAddress
	}
	for _, candidate := range addrs {
		if IsBlockedAddr(candidate) {
			return nil, ErrBlockedAddress
		}
	}
	var lastErr error
	for _, candidate := range addrs {
		conn, err := dialer.DialContext(ctx, network, net.JoinHostPort(candidate.Unmap().String(), port))
		if err == nil {
			return conn, nil
		}
		lastErr = err
	}
	if lastErr != nil {
		return nil, lastErr
	}
	return nil, ErrBlockedAddress
}

// NewSafeClient builds the outbound HTTP client used for webhook delivery:
// no proxy, no redirects, and every dial validates all resolved IPs.
func NewSafeClient(resolver Resolver) *http.Client {
	if resolver == nil {
		resolver = defaultResolver
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	dialer := &net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}
	transport.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		return dialPublic(ctx, network, addr, resolver, dialer)
	}
	return &http.Client{
		Timeout:   10 * time.Second,
		Transport: transport,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return ErrUnsafeRedirect
		},
	}
}
