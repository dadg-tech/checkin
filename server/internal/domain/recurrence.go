package domain

import (
	"cmp"
	"regexp"
	"slices"
	"strings"
	"time"
)

const RecurrenceWindowDays = 365

type RecurrenceMatch struct {
	LogID           int64             `json:"logId"`
	Title           string            `json:"title"`
	DoneDate        string            `json:"doneDate"`
	DaysAgo         int               `json:"daysAgo"`
	OdometerKm      *int64            `json:"odometerKm"`
	DistanceSinceKm *int64            `json:"distanceSinceKm"`
	AmountKopecks   *Kopecks          `json:"amountKopecks"`
	MatchedBy       RecurrenceMatchBy `json:"matchedBy"`
	ActiveWarranty  *ActiveWarranty   `json:"activeWarranty,omitempty"`
}

type RecurrenceMatchBy string

const (
	RecurrenceByZone    RecurrenceMatchBy = "zone"
	RecurrenceBySubject RecurrenceMatchBy = "subject"
	RecurrenceByBoth    RecurrenceMatchBy = "both"
)

type ActiveWarranty struct {
	Title   string `json:"title"`
	EndDate string `json:"endDate"`
	EndKm   *int64 `json:"endKm"`
}

type RecurrenceInput struct {
	Subject           string
	Zones             []ServiceZone
	Date              string
	OdometerKm        *int64
	Today             string
	CurrentOdometerKm *int64
	WindowDays        int
}

type RecurrenceLog struct {
	ServiceLog
	Zones []ServiceZone
}

// Keep the normalization and matching rules in sync with web/src/lib/recurrence.ts.
var recurrenceWords = regexp.MustCompile(`[a-zа-я]+`)
var recurrenceTimingBelt = regexp.MustCompile(`(?:реме?н[а-я]*\s+грм|грм\s+реме?н[а-я]*)`)
var recurrenceStopPrefixes = strings.Fields("замен ремонт диагност стук шум работ провер пробл симптом обслужив chang replac repair diagnost nois knock inspect servic")
var recurrenceStems = strings.Fields(
	"подвеск стойк стоек амортизатор рычаг шаров тормоз суппорт колодк колодок диск рулев рейк реек генератор стартер турбин помп термостат радиатор антифриз масл сцеплен акпп форсунк форсунок катушк катушек свеч ступиц подшипник глушител кондиционер печк " +
		"suspension strut shock bushing brake caliper rotor disc steering alternator starter turbo pump thermostat radiator coolant clutch gearbox injector coil sparkplug bearing muffler",
)

// Aliases cover common inflections in which the vowel disappears.
var recurrenceAliases = map[string]string{"стоек": "стойк", "колодок": "колодк", "реек": "рейк", "форсунок": "форсунк", "катушек": "катушк"}

func recurrencePrefix(word string, prefixes []string) string {
	for _, prefix := range prefixes {
		if strings.HasPrefix(word, prefix) {
			return prefix
		}
	}
	return ""
}

func recurrenceSubject(text string) map[string]bool {
	words := make(map[string]bool)
	text = strings.ReplaceAll(strings.ToLower(text), "ё", "е")
	if recurrenceTimingBelt.MatchString(text) {
		words["ремень_грм"] = true
	}
	for _, word := range recurrenceWords.FindAllString(text, -1) {
		if recurrencePrefix(word, recurrenceStopPrefixes) != "" {
			continue
		}
		if stem := recurrencePrefix(word, recurrenceStems); stem != "" {
			if alias := recurrenceAliases[stem]; alias != "" {
				stem = alias
			}
			words[stem] = true
		} else if len([]rune(word)) >= 4 {
			words[word] = false
		}
	}
	return words
}

func recurrenceOverlaps(left, right map[string]bool) bool {
	overlap := 0
	for word, strong := range left {
		if _, ok := right[word]; ok {
			overlap++
			if strong || overlap >= 2 {
				return true
			}
		}
	}
	return false
}

func recurrenceSameID(a, b *int64) bool {
	return a != nil && b != nil && *a == *b
}

func recurrenceWarranty(input RecurrenceInput, log RecurrenceLog, warranties []Warranty) *ActiveWarranty {
	for _, warranty := range warranties {
		if warranty.Expired || warranty.StartDate > input.Today || warranty.EndDate < input.Today ||
			(warranty.EndKm != nil && input.CurrentOdometerKm != nil && *input.CurrentOdometerKm >= *warranty.EndKm) {
			continue
		}
		if recurrenceSameID(warranty.ServiceLogID, &log.ID) || recurrenceSameID(warranty.ExpenseID, log.ExpenseID) {
			return &ActiveWarranty{Title: warranty.Title, EndDate: warranty.EndDate, EndKm: warranty.EndKm}
		}
	}
	return nil
}

// FindRecurrences compares work dates with the observation date and checks warranty coverage as of today.
func FindRecurrences(input RecurrenceInput, logs []RecurrenceLog, issues []CarIssue, warranties []Warranty) []RecurrenceMatch {
	matches := []RecurrenceMatch{}
	date, err := time.Parse(time.DateOnly, input.Date)
	if err != nil {
		return matches
	}
	if input.Today == "" {
		input.Today = input.Date
	}
	if input.WindowDays <= 0 {
		input.WindowDays = RecurrenceWindowDays
	}
	earliest := date.AddDate(0, 0, -input.WindowDays)
	byIssue, byLog := make(map[int64]CarIssue), make(map[int64]CarIssue)
	for _, issue := range issues {
		if issue.Status == IssueResolved {
			byIssue[issue.ID] = issue
			if issue.ResolvedLogID != nil {
				byLog[*issue.ResolvedLogID] = issue
			}
		}
	}
	subject := recurrenceSubject(input.Subject)
	for _, log := range logs {
		if log.Kind != LogRepair && log.Kind != LogService {
			continue
		}
		done, err := time.Parse(time.DateOnly, log.DoneDate)
		if err != nil || done.Before(earliest) || done.After(date) {
			continue
		}
		issue, resolved := byLog[log.ID]
		if !resolved && log.IssueID != nil {
			issue, resolved = byIssue[*log.IssueID]
		}
		title, issueTitle := recurrenceSubject(log.Title), recurrenceSubject(issue.Title)
		subjectMatch := recurrenceOverlaps(subject, title) || recurrenceOverlaps(subject, issueTitle)
		zoneMatch := slices.ContainsFunc(input.Zones, func(zone ServiceZone) bool {
			return slices.Contains(log.Zones, zone)
		})
		if (!subjectMatch && !zoneMatch) || (log.Kind == LogService && !resolved && !subjectMatch) {
			continue
		}
		match := RecurrenceMatch{
			LogID: log.ID, Title: log.Title, DoneDate: log.DoneDate, DaysAgo: int(date.Sub(done).Hours() / 24),
			OdometerKm: log.OdometerKm, AmountKopecks: log.Amount, MatchedBy: RecurrenceByZone,
			ActiveWarranty: recurrenceWarranty(input, log, warranties),
		}
		if subjectMatch {
			match.MatchedBy = RecurrenceBySubject
			if zoneMatch {
				match.MatchedBy = RecurrenceByBoth
			}
		}
		if input.OdometerKm != nil && log.OdometerKm != nil && *input.OdometerKm >= *log.OdometerKm {
			distance := *input.OdometerKm - *log.OdometerKm
			match.DistanceSinceKm = &distance
		}
		matches = append(matches, match)
	}
	strength := map[RecurrenceMatchBy]int{RecurrenceByZone: 1, RecurrenceBySubject: 2, RecurrenceByBoth: 3}
	slices.SortFunc(matches, func(a, b RecurrenceMatch) int {
		return cmp.Or(cmp.Compare(strength[b.MatchedBy], strength[a.MatchedBy]), cmp.Compare(b.DoneDate, a.DoneDate), cmp.Compare(b.LogID, a.LogID))
	})
	return matches[:min(len(matches), 3)]
}
