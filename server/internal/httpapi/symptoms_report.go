package httpapi

import (
	"fmt"
	"net/http"
	"strings"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"checkin/server/internal/symptomreport"
)

type mechanicBriefCar struct {
	Name       string `json:"name"`
	Spec       string `json:"spec"`
	OdometerKm int64  `json:"odometerKm"`
	Powertrain string `json:"powertrain,omitempty"`
	VIN        string `json:"vin,omitempty"`
}

type mechanicBriefAttachment struct {
	ID          int64    `json:"id"`
	MediaKind   string   `json:"mediaKind"`
	ContentType string   `json:"contentType"`
	DurationSec *float64 `json:"durationSec"`
	SizeBytes   int64    `json:"sizeBytes"`
	CreatedAt   string   `json:"createdAt"`
	FileURL     string   `json:"fileUrl"`
}

type mechanicBriefSymptom struct {
	ID                int64                     `json:"id"`
	Date              string                    `json:"date"`
	OdometerKm        *int64                    `json:"odometerKm"`
	Note              string                    `json:"note"`
	AmbientTempC      *int                      `json:"ambientTempC"`
	DrivingConditions []domain.DrivingCondition `json:"drivingConditions"`
	Attachments       []mechanicBriefAttachment `json:"attachments"`
}

type mechanicBriefTotals struct {
	SymptomCount    int    `json:"symptomCount"`
	AttachmentCount int    `json:"attachmentCount"`
	EarliestDate    string `json:"earliestDate,omitempty"`
	LatestDate      string `json:"latestDate,omitempty"`
}

type mechanicBriefCosts struct {
	TotalKopecks int64 `json:"totalKopecks"`
	ExpenseCount int64 `json:"expenseCount"`
}

type mechanicBrief struct {
	GeneratedAt  string                      `json:"generatedAt"`
	Car          mechanicBriefCar            `json:"car"`
	Symptoms     []mechanicBriefSymptom      `json:"symptoms"`
	Totals       mechanicBriefTotals         `json:"totals"`
	Costs        *mechanicBriefCosts         `json:"costs,omitempty"`
	PrivateNotes []domain.SymptomPrivateNote `json:"privateNotes,omitempty"`
}

func mechanicBriefIncludes(r *http.Request) (vin, costs, notes bool, err error) {
	for _, raw := range r.URL.Query()["include"] {
		for _, token := range strings.Split(raw, ",") {
			switch strings.ToLower(strings.TrimSpace(token)) {
			case "":
			case "vin":
				vin = true
			case "costs":
				costs = true
			case "notes":
				notes = true
			case "private", "all":
				vin, costs, notes = true, true, true
			default:
				return false, false, false, &domain.ValidationError{Field: "include", Message: "Допустимы только vin, costs и notes."}
			}
		}
	}
	if v := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("includePrivate"))); v == "1" || v == "true" {
		vin, costs, notes = true, true, true
	}
	return vin, costs, notes, nil
}

func (a *garageAPI) mechanicBrief(w http.ResponseWriter, r *http.Request) {
	includeVIN, includeCosts, includeNotes, err := mechanicBriefIncludes(r)
	if err != nil {
		handleError(w, r, err)
		return
	}
	scope := carRequest(r)
	car, err := scope.garage.Car(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	entries, err := scope.garage.Symptoms(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	repo := a.forSymptomMedia(scope.CarScope)
	attachments, err := repo.SymptomAttachmentsForCar(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	bySymptom := make(map[int64][]mechanicBriefAttachment)
	for _, item := range attachments {
		bySymptom[item.SymptomID] = append(bySymptom[item.SymptomID], mechanicBriefAttachment{
			ID:          item.ID,
			MediaKind:   item.MediaKind,
			ContentType: item.ContentType,
			DurationSec: item.DurationSec,
			SizeBytes:   item.SizeBytes,
			CreatedAt:   item.CreatedAt,
			FileURL:     fmt.Sprintf("%s/symptoms/%d/attachments/%d/file", carURL(scope.CarID), item.SymptomID, item.ID),
		})
	}
	redact := store.RedactCarText(car.VIN, car.Plate, !includeVIN, !includeCosts)
	brief := mechanicBrief{
		GeneratedAt: domain.Timestamp(),
		Car: mechanicBriefCar{
			Name:       redact(car.Name),
			Spec:       redact(car.Spec),
			OdometerKm: car.OdometerKm,
			Powertrain: string(car.Powertrain),
		},
		Symptoms: make([]mechanicBriefSymptom, 0, len(entries)),
	}
	if includeVIN {
		brief.Car.VIN = car.VIN
	}
	attachmentCount := 0
	for _, entry := range entries {
		conditions := entry.DrivingConditions
		if conditions == nil {
			conditions = []domain.DrivingCondition{}
		}
		items := bySymptom[entry.ID]
		if items == nil {
			items = []mechanicBriefAttachment{}
		}
		if entry.FilePath != "" && entry.ContentType != "" {
			if mediaKind, ok := domain.SymptomMediaKindForContentType(entry.ContentType); ok {
				items = append(items, mechanicBriefAttachment{
					ID:          entry.ID,
					MediaKind:   mediaKind,
					ContentType: entry.ContentType,
					CreatedAt:   entry.Date,
					FileURL:     fmt.Sprintf("%s/symptoms/%d/file", carURL(scope.CarID), entry.ID),
				})
			}
		}
		attachmentCount += len(items)
		brief.Symptoms = append(brief.Symptoms, mechanicBriefSymptom{
			ID:                entry.ID,
			Date:              entry.Date,
			OdometerKm:        entry.OdometerKm,
			Note:              redact(entry.Note),
			AmbientTempC:      entry.AmbientTempC,
			DrivingConditions: conditions,
			Attachments:       items,
		})
	}
	brief.Totals = mechanicBriefTotals{SymptomCount: len(entries), AttachmentCount: attachmentCount}
	if len(entries) > 0 {
		earliest, latest := entries[len(entries)-1].Date, entries[0].Date
		for _, entry := range entries {
			if entry.Date < earliest {
				earliest = entry.Date
			}
			if entry.Date > latest {
				latest = entry.Date
			}
		}
		brief.Totals.EarliestDate, brief.Totals.LatestDate = earliest, latest
	}
	if includeCosts {
		total, count, err := repo.MechanicBriefCosts(r.Context())
		if err != nil {
			handleError(w, r, err)
			return
		}
		brief.Costs = &mechanicBriefCosts{TotalKopecks: total, ExpenseCount: count}
	}
	if includeNotes {
		notes, err := repo.MechanicBriefPrivateNotes(r.Context())
		if err != nil {
			handleError(w, r, err)
			return
		}
		for i := range notes {
			notes[i].Text = redact(notes[i].Text)
		}
		brief.PrivateNotes = notes
	}
	sendJSON(w, http.StatusOK, brief)
}

func (a *garageAPI) symptomReport(w http.ResponseWriter, r *http.Request) {
	repo := carRequest(r).garage
	car, err := repo.Car(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	entries, err := repo.Symptoms(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="`+symptomreport.Filename+`"`)
	lang := readerLanguage(w, r, r.URL.Query().Get("lang"))
	if r.Method == http.MethodHead {
		return
	}
	if err := symptomreport.WriteLocalized(r.Context(), w, a.media, car.Name, entries, lang); err != nil {
		// The response may already contain media. Never finish a partial download.
		panic(http.ErrAbortHandler)
	}
}
