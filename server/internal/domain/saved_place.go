package domain

import (
	"math"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

const MaxSavedPlaces = 500

var savedPlaceIDPattern = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)

type SavedPlaceCategory string

const (
	SavedPlaceCategoryFuel    SavedPlaceCategory = "fuel"
	SavedPlaceCategoryService SavedPlaceCategory = "service"
	SavedPlaceCategoryParking SavedPlaceCategory = "parking"
)

type SavedPlaceParking struct {
	CityCode          ParkingCityCode `json:"cityCode"`
	ZoneCode          string          `json:"zoneCode"`
	HourlyRateKopecks *int64          `json:"hourlyRateKopecks"`
}

type SavedPlace struct {
	ID                     string             `json:"id"`
	Name                   string             `json:"name"`
	Category               SavedPlaceCategory `json:"category"`
	Address                string             `json:"address"`
	Note                   string             `json:"note"`
	Latitude               *float64           `json:"latitude"`
	Longitude              *float64           `json:"longitude"`
	Favorite               bool               `json:"favorite"`
	ExpenseIDs             []int64            `json:"expenseIds"`
	ServiceLogIDs          []int64            `json:"serviceLogIds"`
	DismissedExpenseIDs    []int64            `json:"dismissedExpenseIds,omitempty"`
	DismissedServiceLogIDs []int64            `json:"dismissedServiceLogIds,omitempty"`
	Parking                *SavedPlaceParking `json:"parking,omitempty"`
	CreatedAt              int64              `json:"createdAt"`
	UpdatedAt              int64              `json:"updatedAt"`
}

type SavedPlaceConflict struct {
	ID     string      `json:"id"`
	Name   string      `json:"name"`
	Reason string      `json:"reason"`
	Local  *SavedPlace `json:"local"`
	Server *SavedPlace `json:"server"`
}

type SavedPlaces struct {
	Places    []SavedPlace         `json:"places"`
	UpdatedAt *string              `json:"updatedAt"`
	Conflicts []SavedPlaceConflict `json:"conflicts,omitempty"`
}

type SavedPlaceHistory struct {
	Expenses    []Expense
	ServiceLogs []ServiceLog
}

func savedPlaceEqual(a, b SavedPlace) bool {
	if a.ID != b.ID || a.Name != b.Name || a.Category != b.Category ||
		a.Address != b.Address || a.Note != b.Note ||
		!sameOptionalValue(a.Latitude, b.Latitude) || !sameOptionalValue(a.Longitude, b.Longitude) ||
		a.Favorite != b.Favorite || a.CreatedAt != b.CreatedAt {
		return false
	}
	if !slices.Equal(a.ExpenseIDs, b.ExpenseIDs) || !slices.Equal(a.ServiceLogIDs, b.ServiceLogIDs) ||
		!slices.Equal(a.DismissedExpenseIDs, b.DismissedExpenseIDs) ||
		!slices.Equal(a.DismissedServiceLogIDs, b.DismissedServiceLogIDs) {
		return false
	}
	if (a.Parking == nil) != (b.Parking == nil) {
		return false
	}
	if a.Parking != nil {
		if a.Parking.CityCode != b.Parking.CityCode || a.Parking.ZoneCode != b.Parking.ZoneCode {
			return false
		}
		if (a.Parking.HourlyRateKopecks == nil) != (b.Parking.HourlyRateKopecks == nil) {
			return false
		}
		if a.Parking.HourlyRateKopecks != nil && *a.Parking.HourlyRateKopecks != *b.Parking.HourlyRateKopecks {
			return false
		}
	}
	return true
}

func changedSavedPlace(base SavedPlace, inBase bool, next SavedPlace, inNext bool) bool {
	if inBase != inNext {
		return true
	}
	return inBase && !savedPlaceEqual(base, next)
}

func savedPlacePointer(place SavedPlace) *SavedPlace {
	copy := place
	return &copy
}

// MergeSavedPlaces performs a three-way merge for one private user/car list.
// Independent additions, edits and deletions from either side are preserved.
// The server version wins same-place conflicts, and its links take precedence
// when two merged places claim the same record.
func MergeSavedPlaces(base, local, current []SavedPlace) ([]SavedPlace, []SavedPlaceConflict) {
	baseByID := make(map[string]SavedPlace, len(base))
	localByID := make(map[string]SavedPlace, len(local))
	currentByID := make(map[string]SavedPlace, len(current))
	for _, place := range base {
		baseByID[place.ID] = place
	}
	for _, place := range local {
		localByID[place.ID] = place
	}
	for _, place := range current {
		currentByID[place.ID] = place
	}
	ids := make([]string, 0, len(local)+len(current)+len(base))
	seen := make(map[string]bool, len(local)+len(current)+len(base))
	appendID := func(id string) {
		if !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	for _, place := range current {
		appendID(place.ID)
	}
	for _, place := range local {
		appendID(place.ID)
	}
	for _, place := range base {
		appendID(place.ID)
	}

	merged := make([]SavedPlace, 0, len(ids))
	var conflicts []SavedPlaceConflict
	for _, id := range ids {
		b, inBase := baseByID[id]
		l, inLocal := localByID[id]
		c, inCurrent := currentByID[id]
		localChanged := changedSavedPlace(b, inBase, l, inLocal)
		serverChanged := changedSavedPlace(b, inBase, c, inCurrent)
		switch {
		case !localChanged:
			if inCurrent {
				merged = append(merged, c)
			}
		case !serverChanged:
			if inLocal {
				merged = append(merged, l)
			}
		case inLocal == inCurrent && (!inLocal || savedPlaceEqual(l, c)):
			if inCurrent {
				merged = append(merged, c)
			}
		default:
			name := id
			if inLocal {
				name = l.Name
			} else if inCurrent {
				name = c.Name
			} else if inBase {
				name = b.Name
			}
			reason := "edited_both"
			switch {
			case !inBase && inLocal && inCurrent:
				reason = "added_both"
			case !inLocal && inCurrent:
				reason = "deleted_locally_edited_server"
			case inLocal && !inCurrent:
				reason = "edited_locally_deleted_server"
			}
			conflict := SavedPlaceConflict{ID: id, Name: name, Reason: reason}
			if inLocal {
				conflict.Local = savedPlacePointer(l)
			}
			if inCurrent {
				conflict.Server = savedPlacePointer(c)
			}
			conflicts = append(conflicts, conflict)
			if inCurrent {
				merged = append(merged, c)
			}
		}
	}
	return merged, resolveSavedPlaceLinkCollisions(merged, currentByID, localByID, conflicts)
}

func resolveSavedPlaceLinkCollisions(merged []SavedPlace, current, local map[string]SavedPlace, conflicts []SavedPlaceConflict) []SavedPlaceConflict {
	expenseOwners := make(map[int64]string)
	logOwners := make(map[int64]string)
	for _, place := range merged {
		server := current[place.ID]
		claimSavedPlaceLinks(expenseOwners, place.ID, place.ExpenseIDs, server.ExpenseIDs)
		claimSavedPlaceLinks(logOwners, place.ID, place.ServiceLogIDs, server.ServiceLogIDs)
	}

	reported := make(map[string]bool, len(conflicts))
	for _, conflict := range conflicts {
		reported[conflict.ID] = true
	}
	for i := range merged {
		place := &merged[i]
		server := current[place.ID]
		expenseCount, logCount := len(place.ExpenseIDs), len(place.ServiceLogIDs)
		place.ExpenseIDs = keepOwnedSavedPlaceLinks(expenseOwners, place.ID, place.ExpenseIDs, server.ExpenseIDs)
		place.ServiceLogIDs = keepOwnedSavedPlaceLinks(logOwners, place.ID, place.ServiceLogIDs, server.ServiceLogIDs)
		if len(place.ExpenseIDs) == expenseCount && len(place.ServiceLogIDs) == logCount {
			continue
		}
		if client, ok := local[place.ID]; ok && !reported[place.ID] &&
			(hasLostSavedPlaceLinks(expenseOwners, place.ID, client.ExpenseIDs, server.ExpenseIDs) ||
				hasLostSavedPlaceLinks(logOwners, place.ID, client.ServiceLogIDs, server.ServiceLogIDs)) {
			conflict := SavedPlaceConflict{ID: place.ID, Name: client.Name, Reason: "edited_both", Local: savedPlacePointer(client)}
			if server, ok := current[place.ID]; ok {
				conflict.Server = savedPlacePointer(server)
			}
			conflicts = append(conflicts, conflict)
		}
	}
	return conflicts
}

func claimSavedPlaceLinks(owners map[int64]string, placeID string, links, serverLinks []int64) {
	for _, id := range links {
		if owners[id] == "" || slices.Contains(serverLinks, id) {
			owners[id] = placeID
		}
	}
}

func hasLostSavedPlaceLinks(owners map[int64]string, placeID string, links, serverLinks []int64) bool {
	return slices.ContainsFunc(links, func(id int64) bool {
		return owners[id] != "" && owners[id] != placeID && !slices.Contains(serverLinks, id)
	})
}

func keepOwnedSavedPlaceLinks(owners map[int64]string, placeID string, links, serverLinks []int64) []int64 {
	if !hasLostSavedPlaceLinks(owners, placeID, links, serverLinks) {
		return links
	}
	return slices.DeleteFunc(slices.Clone(links), func(id int64) bool {
		return owners[id] != placeID && !slices.Contains(serverLinks, id)
	})
}

func NormalizeSavedPlaceIDs(places []SavedPlace) {
	for i := range places {
		place := &places[i]
		if place.ExpenseIDs == nil {
			place.ExpenseIDs = []int64{}
		}
		if place.ServiceLogIDs == nil {
			place.ServiceLogIDs = []int64{}
		}
		place.DismissedExpenseIDs = normalizeDismissedIDs(place.DismissedExpenseIDs, place.ExpenseIDs)
		place.DismissedServiceLogIDs = normalizeDismissedIDs(place.DismissedServiceLogIDs, place.ServiceLogIDs)
	}
}

func normalizeDismissedIDs(dismissed, linked []int64) []int64 {
	if len(dismissed) == 0 {
		return nil
	}
	excluded := make(map[int64]bool, len(linked)+len(dismissed))
	for _, id := range linked {
		excluded[id] = true
	}
	var ids []int64
	for _, id := range dismissed {
		if !excluded[id] {
			excluded[id] = true
			ids = append(ids, id)
		}
	}
	slices.Sort(ids)
	return ids
}

func ValidateSavedPlaces(places []SavedPlace) error {
	if len(places) > MaxSavedPlaces {
		return &ValidationError{Field: "places", Message: "Можно сохранить не больше 500 мест."}
	}
	seen := make(map[string]bool, len(places))
	for index := range places {
		place := &places[index]
		if len(place.ID) > 64 || !savedPlaceIDPattern.MatchString(place.ID) {
			return &ValidationError{Field: "places", Message: "Проверьте идентификатор сохранённого места."}
		}
		if seen[place.ID] {
			return &ValidationError{Field: "places", Message: "Сохранённые места не должны повторяться."}
		}
		seen[place.ID] = true
		if strings.TrimSpace(place.Name) == "" {
			return &ValidationError{Field: "name", Message: "Укажите название места."}
		}
		for _, field := range []struct {
			name  string
			value string
			max   int
		}{{"name", place.Name, 120}, {"address", place.Address, 200}, {"note", place.Note, 400}} {
			if err := ValidateLength(field.name, field.value, field.max); err != nil {
				return err
			}
		}
		switch place.Category {
		case SavedPlaceCategoryFuel, SavedPlaceCategoryService, SavedPlaceCategoryParking:
		default:
			return &ValidationError{Field: "category", Message: "Выберите тип сохранённого места."}
		}
		if place.Latitude == nil && place.Longitude == nil {
			if strings.TrimSpace(place.Address) == "" {
				return &ValidationError{Field: "address", Message: "Укажите адрес или координаты места."}
			}
		} else if place.Latitude == nil || place.Longitude == nil ||
			math.IsNaN(*place.Latitude) || math.IsNaN(*place.Longitude) ||
			math.Abs(*place.Latitude) > 90 || math.Abs(*place.Longitude) > 180 {
			return &ValidationError{Field: "latitude", Message: "Укажите корректные координаты места."}
		}
		if place.CreatedAt < 0 || place.UpdatedAt < 0 {
			return &ValidationError{Field: "updatedAt", Message: "Проверьте время сохранения места."}
		}
		if len(place.ExpenseIDs) > 500 || len(place.ServiceLogIDs) > 500 {
			return &ValidationError{Field: "places", Message: "Слишком много связанных записей."}
		}
		for _, ids := range [][]int64{place.ExpenseIDs, place.ServiceLogIDs} {
			for _, id := range ids {
				if id <= 0 {
					return &ValidationError{Field: "places", Message: "Проверьте связанные записи."}
				}
			}
		}
		for _, ids := range [][]int64{place.DismissedExpenseIDs, place.DismissedServiceLogIDs} {
			if len(ids) > 500 {
				return &ValidationError{Field: "places", Message: "Слишком много скрытых записей."}
			}
			for _, id := range ids {
				if id <= 0 {
					return &ValidationError{Field: "places", Message: "Проверьте скрытые записи."}
				}
			}
		}
		if place.Category != SavedPlaceCategoryParking {
			if place.Parking != nil {
				return &ValidationError{Field: "parking", Message: "Данные парковки допустимы только для места парковки."}
			}
			continue
		}
		if place.Parking == nil {
			continue
		}
		switch place.Parking.CityCode {
		case "", "msk", "spb", "kzn":
		default:
			return &ValidationError{Field: "cityCode", Message: "Выберите доступный город парковки."}
		}
		if utf8.RuneCountInString(place.Parking.ZoneCode) > 32 ||
			strings.ContainsFunc(place.Parking.ZoneCode, unicode.IsControl) {
			return &ValidationError{Field: "zoneCode", Message: "Проверьте зону парковки."}
		}
		if place.Parking.HourlyRateKopecks != nil &&
			(*place.Parking.HourlyRateKopecks < 1 || *place.Parking.HourlyRateKopecks > 10_000_000) {
			return &ValidationError{Field: "hourlyRateKopecks", Message: "Укажите тариф от 1 копейки до 100 000 ₽ в час."}
		}
	}
	return nil
}

// ValidateSavedPlaceLinks allows duplicate links only on pins that already share them.
func ValidateSavedPlaceLinks(places, current []SavedPlace) error {
	currentLinks := make(map[string][2][]int64, len(current))
	for _, place := range current {
		currentLinks[place.ID] = [2][]int64{place.ExpenseIDs, place.ServiceLogIDs}
	}
	owners := [2]map[int64]string{make(map[int64]string), make(map[int64]string)}
	for _, place := range places {
		for kind, links := range [2][]int64{place.ExpenseIDs, place.ServiceLogIDs} {
			for _, id := range links {
				if owner := owners[kind][id]; owner != "" && owner != place.ID &&
					(!slices.Contains(currentLinks[owner][kind], id) || !slices.Contains(currentLinks[place.ID][kind], id)) {
					return &ValidationError{Field: "places", Message: "Запись можно связать только с одним сохранённым местом."}
				}
				owners[kind][id] = place.ID
			}
		}
	}
	return nil
}
