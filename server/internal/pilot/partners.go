package pilot

import (
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strings"
)

// ParsePartners reads the operator's allowlist. Telegram IDs stay out of public responses.
func ParsePartners(raw string) ([]Partner, error) {
	var rows []struct {
		Partner
		ChatID int64 `json:"telegramId"`
	}
	if err := json.Unmarshal([]byte(raw), &rows); err != nil || len(rows) == 0 {
		return nil, errors.New("PILOT_PARTNERS must contain a nonempty JSON array")
	}
	ids := map[string]bool{}
	chats := map[int64]bool{}
	limits := map[string]int{"service": 5, "care": 5, "shop": 3}
	validID := regexp.MustCompile("^[a-z0-9_-]{1,40}$")
	var result []Partner
	for _, row := range rows {
		p := row.Partner
		p.TelegramID = row.ChatID
		if loc := p.Location; loc != nil && (loc.Latitude < -90 || loc.Latitude > 90 || loc.Longitude < -180 || loc.Longitude > 180) {
			return nil, errors.New("invalid PILOT_PARTNERS coordinates")
		}
		if !validID.MatchString(p.ID) || ids[p.ID] || p.TelegramID <= 0 || chats[p.TelegramID] || limits[p.Kind] <= 0 || strings.TrimSpace(p.Name) == "" || strings.TrimSpace(p.Address) == "" {
			return nil, errors.New("invalid or duplicate PILOT_PARTNERS entry or pilot capacity exceeded")
		}
		ids[p.ID], chats[p.TelegramID] = true, true
		limits[p.Kind]--
		result = append(result, p)
	}
	return result, nil
}

func ValidRecipients(d Draft, partners []Partner) bool {
	kinds := make(map[string]string, len(partners))
	for _, p := range partners {
		kinds[p.ID] = p.Kind
	}
	care := d.Kind == "wash" || d.Kind == "detailing"
	hasService := false
	for _, id := range d.Partners {
		switch kinds[id] {
		case "care":
			if !care {
				return false
			}
			hasService = true
		case "service":
			if care {
				return false
			}
			hasService = true
		case "shop":
			if care || !slices.ContainsFunc(d.Needs, func(n Need) bool { return n.Quantity > n.FromStock }) {
				return false
			}
		default:
			return false
		}
		delete(kinds, id)
	}
	return hasService
}
