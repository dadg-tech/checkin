package domain

import (
	"cmp"
	"math/big"
	"slices"
	"strconv"
	"strings"
)

// MonthlyPlanHorizonDays is the 1st-of-month look-ahead. Thirty-five days
// covers a short month and the first days of the one after it.
const MonthlyPlanHorizonDays = 35

// MonthlyPlan is the concrete spend list for the next month, separate from
// the three-month savings reserve.
type MonthlyPlan struct {
	AsOf         string            `json:"asOf"`
	Items        []MonthlyPlanItem `json:"items"`
	KnownKopecks *big.Int          `json:"knownKopecks"`
	UnknownCount int               `json:"unknownCount"`
}

type MonthlyPlanItem struct {
	Date       string     `json:"date"`
	End        string     `json:"end,omitempty"`
	Title      string     `json:"title"`
	Amount     *Kopecks   `json:"amountKopecks,omitempty"`
	TargetType string     `json:"targetType,omitempty"`
	TargetID   int64      `json:"targetId,omitempty"`
	Season     TireSeason `json:"season,omitempty"`
	Estimated  bool       `json:"estimated,omitempty"`
}

// Tire changeover windows follow the usual Russian seasons: summer tires after
// the winter-stud period, winter tires before the December requirement.
var tireChangeoverWindows = []struct {
	season     TireSeason
	start, end string
	title      string
}{
	{SummerTires, "03-15", "04-20", "Переобувка на летние"},
	{WinterTires, "10-15", "11-15", "Переобувка на зимние"},
}

// BuildMonthlyPlan lists maintenance due by EstimatedDueDate, OSAGO/KASKO
// renewals, and a seasonal tire changeover when a real tire set exists.
// Prices stay empty when the garage has no recorded cost.
func BuildMonthlyPlan(today string, items []MaintenanceItem, policies []InsurancePolicy, tires Tires, obligations ...EstimatedObligation) MonthlyPlan {
	plan := MonthlyPlan{AsOf: today, Items: []MonthlyPlanItem{}, KnownKopecks: new(big.Int)}
	if ValidateDate("today", today) != nil {
		return plan
	}
	until := AddCalendarDays(today, MonthlyPlanHorizonDays)
	for _, item := range items {
		if item.Kind != MaintenanceService || item.EstimatedDueDate == nil {
			continue
		}
		date := *item.EstimatedDueDate
		if date < today || date > until {
			continue
		}
		title := strings.TrimSpace(item.Title)
		if title == "" {
			continue
		}
		plan.add(MonthlyPlanItem{
			Date: date, Title: title, Amount: positiveKopecks(item.ExpectedAmountKopecks, item.LastAmountKopecks),
			TargetType: "maintenance", TargetID: item.ID,
		})
	}
	for _, policy := range policies {
		if policy.Kind != InsuranceOSAGO && policy.Kind != InsuranceKASKO {
			continue
		}
		if policy.EndDate < today || policy.EndDate > until {
			continue
		}
		title := policy.Kind.LabelRU()
		if company := strings.TrimSpace(policy.Company); company != "" {
			title += " · " + company
		}
		plan.add(MonthlyPlanItem{
			Date: policy.EndDate, Title: title, Amount: positiveKopecks(policy.PremiumKopecks),
			TargetType: "insurance", TargetID: policy.ID,
		})
	}
	plan.addTireChangeover(today, until, tires)
	for _, obligation := range obligations {
		if obligation.Date < today || obligation.Date > until || obligation.AmountKopecks <= 0 {
			continue
		}
		amount := obligation.AmountKopecks
		plan.add(MonthlyPlanItem{
			Date: obligation.Date, Title: obligation.Title, Amount: &amount,
			TargetType: obligation.Kind, Estimated: true,
		})
	}
	slices.SortFunc(plan.Items, func(a, b MonthlyPlanItem) int {
		return cmp.Or(cmp.Compare(a.sortDate(today), b.sortDate(today)), cmp.Compare(a.Title, b.Title))
	})
	return plan
}

// BuildSeasonalTirePlan lists upcoming tire changeover windows for recommendations.
func BuildSeasonalTirePlan(today string, tires Tires) []MonthlyPlanItem {
	if ValidateDate("today", today) != nil {
		return nil
	}
	plan := MonthlyPlan{KnownKopecks: new(big.Int)}
	plan.addTireChangeover(today, AddCalendarDays(today, MonthlyPlanHorizonDays), tires)
	return plan.Items
}

func (plan *MonthlyPlan) add(item MonthlyPlanItem) {
	plan.Items = append(plan.Items, item)
	if item.Amount == nil {
		plan.UnknownCount++
		return
	}
	plan.KnownKopecks.Add(plan.KnownKopecks, big.NewInt(int64(*item.Amount)))
}

func (item MonthlyPlanItem) sortDate(today string) string {
	if item.Date < today {
		return today
	}
	return item.Date
}

func positiveKopecks(amounts ...*Kopecks) *Kopecks {
	for _, amount := range amounts {
		if amount != nil && *amount > 0 {
			return amount
		}
	}
	return nil
}

func (plan *MonthlyPlan) addTireChangeover(today, until string, tires Tires) {
	year, err := strconv.Atoi(today[:4])
	if err != nil {
		return
	}
	latest, hasLatest := latestChangeover(tires.Changeovers)
	for _, window := range tireChangeoverWindows {
		if !tireSeasonTracked(tires, window.season) {
			continue
		}
		if hasLatest && latest.Season == window.season {
			continue
		}
		for y := year; y <= year+1; y++ {
			start := strconv.Itoa(y) + "-" + window.start
			end := strconv.Itoa(y) + "-" + window.end
			if start <= until && today <= end {
				plan.add(MonthlyPlanItem{
					Date: start, End: end, Title: window.title,
					TargetType: "tires", Season: window.season,
				})
				return
			}
		}
	}
}

func tireSeasonTracked(tires Tires, season TireSeason) bool {
	for _, set := range tires.Sets {
		if set.Season == season && tireSetRecorded(set) {
			return true
		}
	}
	for _, change := range tires.Changeovers {
		if change.Season == season {
			return true
		}
	}
	return false
}

func tireSetRecorded(set TireSet) bool {
	return strings.TrimSpace(set.Model) != "" || strings.TrimSpace(set.Size) != "" ||
		set.PurchaseDate != nil || strings.TrimSpace(set.StorageLocation) != ""
}

func latestChangeover(changes []TireChangeover) (TireChangeover, bool) {
	if len(changes) == 0 {
		return TireChangeover{}, false
	}
	latest := slices.MaxFunc(changes, func(a, b TireChangeover) int {
		return cmp.Or(cmp.Compare(a.Date, b.Date), cmp.Compare(a.OdometerKm, b.OdometerKm), cmp.Compare(a.ID, b.ID))
	})
	return latest, true
}
