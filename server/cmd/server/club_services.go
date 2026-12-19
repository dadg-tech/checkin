package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strings"
	"unicode/utf8"

	"checkin/server/internal/pilot"
	"checkin/server/internal/store"
)

func parseClubServices(raw string) ([]store.ClubService, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, nil
	}
	var entries []struct {
		ID       string `json:"id"`
		Name     string `json:"name"`
		Address  string `json:"address"`
		Location struct {
			Latitude  *float64 `json:"latitude"`
			Longitude *float64 `json:"longitude"`
		} `json:"location"`
	}
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.DisallowUnknownFields()
	if dec.Decode(&entries) != nil || dec.Decode(new(any)) != io.EOF || entries == nil || len(entries) > 100 {
		return nil, errors.New("CLUB_SERVICES must be an array of up to 100 public service locations")
	}
	validID := regexp.MustCompile("^[a-z0-9_-]{1,40}$")
	seen := map[string]bool{}
	out := make([]store.ClubService, 0, len(entries))
	for i, entry := range entries {
		lat, lon := entry.Location.Latitude, entry.Location.Longitude
		name, address := strings.TrimSpace(entry.Name), strings.TrimSpace(entry.Address)
		if !validID.MatchString(entry.ID) || seen[entry.ID] || name == "" || utf8.RuneCountInString(name) > 100 ||
			address == "" || utf8.RuneCountInString(address) > 240 ||
			lat == nil || *lat < -85 || *lat > 85 || lon == nil || *lon < -180 || *lon > 180 {
			return nil, fmt.Errorf("invalid CLUB_SERVICES entry %d: check unique id, name, address and coordinates", i+1)
		}
		seen[entry.ID] = true
		out = append(out, store.ClubService{
			ID: entry.ID, Name: name, Address: address,
			Location: pilot.Location{Latitude: *lat, Longitude: *lon},
		})
	}
	return out, nil
}
