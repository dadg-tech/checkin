package outbound

import (
	"context"
	"errors"
	"net/http"
	"net/netip"
	"testing"
	"time"
)

func TestSSRFBlockedAddressesAndURLs(t *testing.T) {
	t.Parallel()
	blocked := []string{
		"127.0.0.1", "127.0.0.2", "10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1",
		"169.254.169.254", "100.100.100.200", "192.0.0.192", "0.0.0.0", "0.0.0.1", "0.1.2.3",
		"100.64.0.1", "192.0.2.1", "198.51.100.1", "203.0.113.1", "240.0.0.1",
		"224.0.0.1", "255.255.255.255", "::1", "::", "fc00::1", "fd00:ec2::254", "fe80::1",
		"2001:db8::1", "::ffff:127.0.0.1", "::ffff:169.254.169.254",
	}
	for _, raw := range blocked {
		if addr, err := netip.ParseAddr(raw); err != nil || !IsBlockedAddr(addr) {
			t.Errorf("address %s not blocked (err=%v)", raw, err)
		}
	}
	for _, raw := range []string{"8.8.8.8", "93.184.216.34", "1.1.1.1", "2606:4700:4700::1111"} {
		if addr, err := netip.ParseAddr(raw); err != nil || IsBlockedAddr(addr) {
			t.Errorf("public address %s blocked (err=%v)", raw, err)
		}
	}
	for _, raw := range []string{
		"http://hooks.example.com/hook",
		"https://user:pass@hooks.example.com/hook",
		"https://hooks.example.com/hook#fragment",
		"https://localhost/hook",
		"https://sub.localhost/hook",
		"https://127.0.0.1/hook",
		"https://169.254.169.254/latest/meta-data",
		"https://[::1]/hook",
		"https://hooks.example.com:99999/hook",
		"https://hooks.example.com/hook\\evil",
		"https://hooks.example.com/hook with space",
		"",
	} {
		if parsed, err := ValidatePublicHTTPSURL(raw); err == nil {
			t.Errorf("URL %q accepted: %v", raw, parsed)
		}
	}
	for _, raw := range []string{" HTTPS://hooks.example.com/checkin?car=1 ", "https://93.184.216.34/hook"} {
		if parsed, err := ValidatePublicHTTPSURL(raw); err != nil || parsed.Scheme != "https" {
			t.Errorf("valid URL %q rejected: %v", raw, err)
		}
	}
}

func TestSafeClientRejectsAnyBlockedDNSAnswer(t *testing.T) {
	t.Parallel()
	public := netip.MustParseAddr("93.184.216.34")
	for _, raw := range []string{
		"192.0.0.192", "240.0.0.1", "0.0.0.1", "100.64.0.1",
		"169.254.169.254", "192.0.2.1", "2001:db8::1",
	} {
		t.Run(raw, func(t *testing.T) {
			blocked := netip.MustParseAddr(raw)
			for _, answers := range [][]netip.Addr{{blocked}, {blocked, public}, {public, blocked}} {
				client := NewSafeClient(func(context.Context, string) ([]netip.Addr, error) {
					return answers, nil
				})
				req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, "https://hooks.example.test/hook", nil)
				if err != nil {
					t.Fatal(err)
				}
				if _, err := client.Do(req); !errors.Is(err, ErrBlockedAddress) {
					t.Fatalf("dial with %v = %v, want ErrBlockedAddress", answers, err)
				}
			}
		})
	}
}

func TestSafeClientConfiguration(t *testing.T) {
	t.Parallel()
	client := NewSafeClient(nil)
	if client.Timeout != 10*time.Second || client.Transport.(*http.Transport).Proxy != nil {
		t.Fatalf("safe client configuration: %+v", client)
	}
	if err := client.CheckRedirect(nil, nil); !errors.Is(err, ErrUnsafeRedirect) {
		t.Fatalf("redirect = %v, want ErrUnsafeRedirect", err)
	}
}
