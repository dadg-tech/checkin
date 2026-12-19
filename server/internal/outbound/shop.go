package outbound

import (
	"net/url"
	"regexp"
	"strings"
	"unicode"
)

var (
	shopVIN       = regexp.MustCompile(`[A-HJ-NPR-Za-hj-npr-z0-9]{17}`)
	percentEscape = regexp.MustCompile(`%[0-9a-fA-F]{2}`)
)

// ParseShopURL accepts HTTPS links that can be shared without including a VIN.
func ParseShopURL(raw string) *url.URL {
	if strings.ContainsRune(raw, '\\') || strings.IndexFunc(raw, unicode.IsSpace) >= 0 {
		return nil
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme != "https" || parsed.Hostname() == "" || parsed.User != nil {
		return nil
	}
	decoded, err := url.PathUnescape(raw)
	if err != nil || shopVIN.MatchString(raw) {
		return nil
	}
	for pass := 0; pass < 3; pass++ {
		if strings.ContainsAny(decoded, "\r\n") || shopVIN.MatchString(decoded) {
			return nil
		}
		// A literal percent from an earlier pass must not hide other escapes.
		next := percentEscape.ReplaceAllStringFunc(decoded, func(escape string) string {
			value, _ := url.PathUnescape(escape)
			return value
		})
		if next == decoded {
			break
		}
		decoded = next
	}
	return parsed
}
