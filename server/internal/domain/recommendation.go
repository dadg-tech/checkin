package domain

import (
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"
)

type RecommendationKind string

const (
	RecommendationOverdue      RecommendationKind = "overdue"
	RecommendationUpcoming     RecommendationKind = "upcoming"
	RecommendationStaleMileage RecommendationKind = "stale_mileage"
	RecommendationFillRhythm   RecommendationKind = "fill_rhythm"
	RecommendationSeasonal     RecommendationKind = "seasonal"
	RecommendationWarranty     RecommendationKind = "warranty"
	RecommendationInsurance    RecommendationKind = "insurance"
)

type RecommendationSeverity string

const (
	RecommendationUrgent  RecommendationSeverity = "urgent"
	RecommendationWarning RecommendationSeverity = "warning"
	RecommendationNotice  RecommendationSeverity = "notice"
	RecommendationInfo    RecommendationSeverity = "info"
)

type RecommendationAction string

const (
	RecommendationActionDone    RecommendationAction = "done"
	RecommendationActionSnooze  RecommendationAction = "snooze"
	RecommendationActionDismiss RecommendationAction = "dismiss"
)

func (a RecommendationAction) Valid() bool {
	return a == RecommendationActionDone || a == RecommendationActionSnooze || a == RecommendationActionDismiss
}

// Recommendation is a derived, explainable suggestion for one car. The state
// overlay (done, snoozed, dismissed) lives in the store, keyed by Key.
type Recommendation struct {
	Key                string                 `json:"key"`
	CarID              CarID                  `json:"carId,omitempty"`
	Kind               RecommendationKind     `json:"kind"`
	Severity           RecommendationSeverity `json:"severity"`
	Title              string                 `json:"title"`
	DueDate            *string                `json:"dueDate,omitempty"`
	DaysRemaining      *int64                 `json:"daysRemaining,omitempty"`
	DueOdometerKm      *int64                 `json:"dueOdometerKm,omitempty"`
	KmRemaining        *int64                 `json:"kmRemaining,omitempty"`
	EstimatedDate      *string                `json:"estimatedDate,omitempty"`
	OdometerKm         *int64                 `json:"odometerKm,omitempty"`
	OdometerUpdatedAt  *string                `json:"odometerUpdatedAt,omitempty"`
	DaysSinceOdometer  *int64                 `json:"daysSinceOdometer,omitempty"`
	MedianIntervalDays *int64                 `json:"medianIntervalDays,omitempty"`
	WindowStart        *string                `json:"windowStart,omitempty"`
	WindowEnd          *string                `json:"windowEnd,omitempty"`
	Season             TireSeason             `json:"season,omitempty"`
	EndDate            *string                `json:"endDate,omitempty"`
	EndKm              *int64                 `json:"endKm,omitempty"`
	PolicyKind         InsurancePolicyKind    `json:"policyKind,omitempty"`
	Company            string                 `json:"company,omitempty"`
	PolicyNumber       string                 `json:"policyNumber,omitempty"`
	AmountKopecks      *Kopecks               `json:"amountKopecks,omitempty"`
	TargetType         string                 `json:"targetType,omitempty"`
	TargetID           int64                  `json:"targetId,omitempty"`
	TargetKey          string                 `json:"targetKey,omitempty"`
	NotifiedAt         int64                  `json:"-"`
	SnoozedUntil       int64                  `json:"-"`
}

type RecommendationList struct {
	AsOf           string           `json:"asOf"`
	CarID          CarID            `json:"carId,omitempty"`
	CarName        string           `json:"carName,omitempty"`
	Currency       string           `json:"currency,omitempty"`
	Items          []Recommendation `json:"items"`
	LastNotifiedAt int64            `json:"-"`
}

// OdometerRecord is one dated odometer or fill-up reading.
type OdometerRecord struct {
	Date       string
	OdometerKm int64
}

// RecommendationInput is the car history snapshot used to derive suggestions.
type RecommendationInput struct {
	Today           string
	Car             Car
	Items           []MaintenanceItem
	Policies        []InsurancePolicy
	Warranties      []Warranty
	Seasonal        []MonthlyPlanItem
	OdometerRecords []OdometerRecord
}

const (
	fillRhythmMinRecords = 6
	fillRhythmMaxRecords = 10
	fillRhythmMinElapsed = 4
	fillRhythmMaxElapsed = 90
)

// FillUpRhythm detects a break in the usual fill-up or odometer entry rhythm.
// It considers the last 6-10 dated records and triggers only when the elapsed
// time since the newest record exceeds 1.4x the median interval.
func FillUpRhythm(records []OdometerRecord, today string) (Recommendation, bool) {
	if today == "" {
		return Recommendation{}, false
	}
	dates := make([]string, 0, len(records))
	for _, record := range records {
		date := strings.TrimSpace(record.Date)
		if date == "" || date > today || ValidateDate("date", date) != nil {
			continue
		}
		dates = append(dates, date)
	}
	if len(dates) == 0 {
		return Recommendation{}, false
	}
	slices.Sort(dates)
	unique := dates[:0]
	for _, date := range dates {
		if len(unique) == 0 || unique[len(unique)-1] != date {
			unique = append(unique, date)
		}
	}
	if len(unique) > fillRhythmMaxRecords {
		unique = unique[len(unique)-fillRhythmMaxRecords:]
	}
	if len(unique) < fillRhythmMinRecords {
		return Recommendation{}, false
	}
	last := unique[len(unique)-1]
	elapsed := daysBetween(last, today)
	if elapsed < fillRhythmMinElapsed || elapsed > fillRhythmMaxElapsed {
		return Recommendation{}, false
	}
	intervals := make([]int64, 0, len(unique)-1)
	for i := 1; i < len(unique); i++ {
		days := daysBetween(unique[i-1], unique[i])
		if days <= 0 {
			continue
		}
		intervals = append(intervals, days)
	}
	if len(intervals) < fillRhythmMinRecords-1 {
		return Recommendation{}, false
	}
	slices.Sort(intervals)
	n := len(intervals)
	medianTimes2 := intervals[n/2] * 2
	if n%2 == 0 {
		medianTimes2 = intervals[n/2-1] + intervals[n/2]
	}
	// Strict elapsed > 1.4 * median, using integer arithmetic:
	// elapsed > 14/10 * medianTimes2/2  <=>  elapsed*10 > medianTimes2*7.
	if medianTimes2 <= 0 || elapsed*10 <= medianTimes2*7 {
		return Recommendation{}, false
	}
	medianDays := (medianTimes2 + 1) / 2
	return Recommendation{
		Key:                "fill_rhythm:" + last,
		Kind:               RecommendationFillRhythm,
		Severity:           RecommendationNotice,
		Title:              "Пробег",
		OdometerUpdatedAt:  &last,
		DaysSinceOdometer:  &elapsed,
		MedianIntervalDays: &medianDays,
		TargetType:         "odometer",
	}, true
}

// BuildRecommendations derives open suggestions from evaluated car history.
func BuildRecommendations(in RecommendationInput) []Recommendation {
	out := make([]Recommendation, 0)
	if in.Today == "" {
		return out
	}
	for _, item := range in.Items {
		if item.Status != MaintenanceOverdue && item.Status != MaintenanceDueSoon {
			continue
		}
		title := strings.TrimSpace(item.Title)
		if title == "" {
			continue
		}
		kind, severity := RecommendationUpcoming, RecommendationWarning
		if item.Status == MaintenanceOverdue {
			kind, severity = RecommendationOverdue, RecommendationUrgent
		}
		out = append(out, Recommendation{
			Key:   "maintenance:" + strconv.FormatInt(item.ID, 10) + ":" + MaintenanceVersion(item),
			CarID: CarID(in.Car.ID), Kind: kind, Severity: severity, Title: title,
			DueDate: item.DueDate, DaysRemaining: item.DaysRemaining,
			DueOdometerKm: item.DueOdometerKm, KmRemaining: item.KmRemaining,
			EstimatedDate: item.EstimatedDueDate,
			AmountKopecks: positiveKopecks(item.ExpectedAmountKopecks, item.LastAmountKopecks),
			TargetType:    "maintenance", TargetID: item.ID,
		})
	}
	if in.Car.OdometerUpdatedAt != nil && StaleMileage(in.Car, in.Today) {
		updated := *in.Car.OdometerUpdatedAt
		days := daysBetween(updated, in.Today)
		km := in.Car.OdometerKm
		out = append(out, Recommendation{
			Key: "stale_mileage:" + updated, CarID: CarID(in.Car.ID), Kind: RecommendationStaleMileage,
			Severity: RecommendationNotice, Title: "Пробег",
			OdometerKm: &km, OdometerUpdatedAt: &updated, DaysSinceOdometer: &days,
			TargetType: "odometer",
		})
	}
	if rec, ok := FillUpRhythm(in.OdometerRecords, in.Today); ok {
		rec.CarID = CarID(in.Car.ID)
		if rec.OdometerKm == nil {
			km := in.Car.OdometerKm
			rec.OdometerKm = &km
		}
		out = append(out, rec)
	}
	for _, item := range in.Seasonal {
		if item.Season == "" || item.Date == "" {
			continue
		}
		title := strings.TrimSpace(item.Title)
		if title == "" {
			title = "Сезонная подготовка"
		}
		start := item.Date
		rec := Recommendation{
			Key: "seasonal:" + string(item.Season) + ":" + start, CarID: CarID(in.Car.ID),
			Kind: RecommendationSeasonal, Severity: RecommendationNotice, Title: title,
			WindowStart: &start, Season: item.Season, TargetType: "tires",
		}
		if item.End != "" {
			end := item.End
			rec.WindowEnd = &end
		}
		out = append(out, rec)
	}
	for _, policy := range in.Policies {
		daysLeft, _, due := InsuranceReminderWindow(in.Today, policy.EndDate)
		if !due || policy.EndDate < in.Today {
			continue
		}
		severity := RecommendationNotice
		switch {
		case daysLeft <= 3:
			severity = RecommendationUrgent
		case daysLeft <= 14:
			severity = RecommendationWarning
		}
		end := policy.EndDate
		days := int64(daysLeft)
		out = append(out, Recommendation{
			Key:   "insurance:" + strconv.FormatInt(policy.ID, 10) + ":" + policy.EndDate,
			CarID: CarID(in.Car.ID), Kind: RecommendationInsurance, Severity: severity, Title: policy.Company,
			EndDate: &end, DaysRemaining: &days, PolicyKind: policy.Kind,
			Company: policy.Company, PolicyNumber: policy.PolicyNumber,
			AmountKopecks: positiveKopecks(policy.PremiumKopecks),
			TargetType:    "insurance", TargetID: policy.ID,
		})
	}
	for _, warranty := range in.Warranties {
		if warranty.Expired {
			continue
		}
		deadline := warranty.EndDate
		if warranty.EstimatedDate != nil && *warranty.EstimatedDate < deadline {
			deadline = *warranty.EstimatedDate
		}
		daysLeft := daysBetween(in.Today, deadline)
		var remainingKm *int64
		if warranty.EndKm != nil {
			km := *warranty.EndKm - in.Car.OdometerKm
			remainingKm = &km
		}
		kmDue := remainingKm != nil && *remainingKm <= 1000
		if daysLeft > 30 && !kmDue {
			continue
		}
		severity := RecommendationNotice
		if daysLeft <= 14 || (remainingKm != nil && *remainingKm <= 0) {
			severity = RecommendationWarning
		}
		if daysLeft <= 3 {
			severity = RecommendationUrgent
		}
		end := warranty.EndDate
		keyEnd := "0"
		if warranty.EndKm != nil {
			keyEnd = strconv.FormatInt(*warranty.EndKm, 10)
		}
		out = append(out, Recommendation{
			Key:   "warranty:" + warranty.ID + ":" + warranty.EndDate + ":" + keyEnd,
			CarID: CarID(in.Car.ID), Kind: RecommendationWarranty, Severity: severity, Title: warranty.Title,
			EndDate: &end, DaysRemaining: &daysLeft, EstimatedDate: warranty.EstimatedDate,
			EndKm: warranty.EndKm, KmRemaining: remainingKm,
			TargetType: "warranty", TargetKey: warranty.ID,
		})
	}
	slices.SortFunc(out, func(a, b Recommendation) int {
		return cmp.Or(
			cmp.Compare(severityRank(a.Severity), severityRank(b.Severity)),
			cmp.Compare(recommendationDeadline(a), recommendationDeadline(b)),
			cmp.Compare(a.Key, b.Key),
		)
	})
	return out
}

func severityRank(severity RecommendationSeverity) int {
	switch severity {
	case RecommendationUrgent:
		return 0
	case RecommendationWarning:
		return 1
	case RecommendationNotice:
		return 2
	default:
		return 3
	}
}

func recommendationDeadline(r Recommendation) string {
	for _, value := range []*string{r.DueDate, r.WindowStart, r.EndDate, r.OdometerUpdatedAt} {
		if value != nil && *value != "" {
			return *value
		}
	}
	return ""
}

func daysBetween(from, to string) int64 {
	start, err1 := time.Parse(time.DateOnly, from)
	end, err2 := time.Parse(time.DateOnly, to)
	if err1 != nil || err2 != nil {
		return 0
	}
	return int64(end.Sub(start).Hours() / 24)
}

// RecommendationToken fits a recommendation identity in Telegram callback data.
func RecommendationToken(key string) string {
	sum := sha256.Sum256([]byte(key))
	return hex.EncodeToString(sum[:8])
}

// RecommendationTitleRU returns a readable Russian subject for a recommendation.
func RecommendationTitleRU(r Recommendation) string {
	switch r.Kind {
	case RecommendationStaleMileage, RecommendationFillRhythm:
		return "Обновить пробег"
	case RecommendationInsurance:
		label := r.PolicyKind.LabelRU()
		if label == "" {
			label = "Страховка"
		}
		if r.Company != "" {
			return label + " · " + r.Company
		}
		return label
	default:
		return r.Title
	}
}

// RecommendationReasonRU explains why a recommendation appeared.
func RecommendationReasonRU(r Recommendation) string {
	switch r.Kind {
	case RecommendationOverdue, RecommendationUpcoming:
		var parts []string
		if r.DueDate != nil {
			when := FormatDateRU(*r.DueDate)
			switch {
			case r.DaysRemaining != nil && *r.DaysRemaining < 0:
				parts = append(parts, fmt.Sprintf("срок %s, просрочено на %d дн.", when, -*r.DaysRemaining))
			case r.DaysRemaining != nil && *r.DaysRemaining == 0:
				parts = append(parts, "срок сегодня, "+when)
			case r.DaysRemaining != nil:
				parts = append(parts, fmt.Sprintf("срок %s, через %d дн.", when, *r.DaysRemaining))
			default:
				parts = append(parts, "срок "+when)
			}
		}
		if r.DueOdometerKm != nil {
			at := FormatOdometerRU(*r.DueOdometerKm)
			switch {
			case r.KmRemaining != nil && *r.KmRemaining < 0:
				parts = append(parts, fmt.Sprintf("пробег %s, перепробег %s", at, FormatOdometerRU(-*r.KmRemaining)))
			case r.KmRemaining != nil:
				parts = append(parts, fmt.Sprintf("пробег %s, осталось %s", at, FormatOdometerRU(*r.KmRemaining)))
			default:
				parts = append(parts, "пробег "+at)
			}
		}
		if len(parts) == 0 && r.EstimatedDate != nil {
			parts = append(parts, "ориентировочно "+FormatDateRU(*r.EstimatedDate))
		}
		return strings.Join(parts, " · ")
	case RecommendationStaleMileage:
		when := ""
		if r.OdometerUpdatedAt != nil {
			when = " с " + FormatDateRU(*r.OdometerUpdatedAt)
		}
		days := ""
		if r.DaysSinceOdometer != nil {
			days = fmt.Sprintf(" (%d дн.)", *r.DaysSinceOdometer)
		}
		return "Пробег не обновлялся" + when + days + " — прогноз по пробегу может быть неточным"
	case RecommendationFillRhythm:
		median := int64(0)
		if r.MedianIntervalDays != nil {
			median = *r.MedianIntervalDays
		}
		elapsed := int64(0)
		if r.DaysSinceOdometer != nil {
			elapsed = *r.DaysSinceOdometer
		}
		return fmt.Sprintf("Обычно пробег обновляется раз в ~%d дн., а с последней записи прошло %d дн. — запишите пробег, чтобы прогноз оставался точным", median, elapsed)
	case RecommendationSeasonal:
		window := ""
		if r.WindowStart != nil && r.WindowEnd != nil {
			window = fmt.Sprintf("Окно переобувки: %s — %s", FormatDateRU(*r.WindowStart), FormatDateRU(*r.WindowEnd))
		} else if r.WindowStart != nil {
			window = "Окно переобувки с " + FormatDateRU(*r.WindowStart)
		}
		if window == "" {
			window = "Сезонная подготовка автомобиля"
		}
		return window
	case RecommendationInsurance:
		label := r.PolicyKind.LabelRU()
		if label == "" {
			label = "Полис"
		}
		details := []string{label}
		if r.Company != "" {
			details = append(details, r.Company)
		}
		if r.PolicyNumber != "" {
			details = append(details, "№"+r.PolicyNumber)
		}
		line := "Полис " + strings.Join(details, " · ")
		if r.EndDate != nil {
			line += " заканчивается " + FormatDateRU(*r.EndDate)
		}
		if r.DaysRemaining != nil {
			if *r.DaysRemaining == 0 {
				line += " (сегодня)"
			} else {
				line += fmt.Sprintf(" (через %d дн.)", *r.DaysRemaining)
			}
		}
		return line
	case RecommendationWarranty:
		line := "Гарантия"
		if r.EndDate != nil {
			line += " до " + FormatDateRU(*r.EndDate)
		}
		if r.DaysRemaining != nil && *r.DaysRemaining >= 0 && *r.DaysRemaining <= 30 {
			line += fmt.Sprintf(" (через %d дн.)", *r.DaysRemaining)
		}
		if r.EndKm != nil {
			line += " или " + FormatOdometerRU(*r.EndKm)
		}
		if r.KmRemaining != nil && *r.KmRemaining >= 0 && *r.KmRemaining <= 1000 {
			line += ", осталось " + FormatOdometerRU(*r.KmRemaining)
		}
		return line
	default:
		return ""
	}
}
