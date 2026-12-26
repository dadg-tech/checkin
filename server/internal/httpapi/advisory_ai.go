package httpapi

import (
	"net/http"
	"strings"

	"checkin/server/internal/ai"
	"checkin/server/internal/domain"
)

func (a *aiAPI) repairVsSellAI(w http.ResponseWriter, r *http.Request) {
	if !a.requireDocumentAI(w, r, true) {
		return
	}
	var request struct {
		wave2Consent
		MarketValueKopecks   *domain.Kopecks `json:"marketValueKopecks"`
		AnnualCostKopecks    *domain.Kopecks `json:"annualCostKopecks"`
		PlannedRepairKopecks *domain.Kopecks `json:"plannedRepairKopecks"`
		Forecast12mKopecks   *domain.Kopecks `json:"forecast12mKopecks"`
		RepairRatioPercent   *float64        `json:"repairRatioPercent"`
		RecommendationHint   string          `json:"recommendationHint"`
	}
	if !decodeJSON(w, r, &request) || !requireWave2Consent(w, request.Consent) {
		return
	}
	if request.MarketValueKopecks == nil || *request.MarketValueKopecks <= 0 || *request.MarketValueKopecks > domain.MaxExpectedAmountKopecks {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите положительную рыночную оценку.", "marketValueKopecks")
		return
	}
	for _, amount := range []struct {
		field string
		value *domain.Kopecks
	}{
		{"annualCostKopecks", request.AnnualCostKopecks},
		{"plannedRepairKopecks", request.PlannedRepairKopecks},
		{"forecast12mKopecks", request.Forecast12mKopecks},
	} {
		if amount.value == nil || *amount.value < 0 || *amount.value > domain.MaxExpectedAmountKopecks {
			sendError(w, http.StatusBadRequest, "validation_error", "Укажите неотрицательные расходы.", amount.field)
			return
		}
	}
	if request.RepairRatioPercent == nil || *request.RepairRatioPercent < 0 || *request.RepairRatioPercent > 1000 {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите корректную долю расходов (0–1000%).", "repairRatioPercent")
		return
	}
	ctx := r.Context()
	car, err := carRequest(r).aiCar.Car(ctx)
	if err != nil {
		handleError(w, r, err)
		return
	}
	result, _, err := a.ai.ExplainRepairVsSell(ctx, aiScope(r), ai.RepairVsSellInput{
		CarName:            withoutCarIdentifiers(car.Name, car.VIN, car.Plate),
		CarSpec:            withoutCarIdentifiers(car.Spec, car.VIN, car.Plate),
		OdometerKm:         car.OdometerKm,
		MarketValueKopecks: *request.MarketValueKopecks, AnnualCostKopecks: *request.AnnualCostKopecks,
		PlannedRepairKopecks: *request.PlannedRepairKopecks, Forecast12mKopecks: *request.Forecast12mKopecks,
		RepairRatioPercent: *request.RepairRatioPercent, RecommendationHint: request.RecommendationHint,
	})
	sendWave2AIResult(w, r, result, err, "")
}

func (a *aiAPI) comparePartsAI(w http.ResponseWriter, r *http.Request) {
	if !a.requireDocumentAI(w, r, true) {
		return
	}
	var request struct {
		wave2Consent
		Zone domain.ServiceZone `json:"zone"`
		Name string             `json:"name"`
		Side string             `json:"side"`
		Axle string             `json:"axle"`
	}
	if !decodeJSON(w, r, &request) || !requireWave2Consent(w, request.Consent) {
		return
	}
	if err := domain.ValidateServiceZones([]domain.ServiceZone{request.Zone}); err != nil {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите узел автомобиля.", "zone")
		return
	}
	name := strings.Join(strings.Fields(request.Name), " ")
	if name == "" {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите название позиции.", "name")
		return
	}
	if err := domain.ValidateLength("name", name, 120); err != nil {
		handleError(w, r, err)
		return
	}
	ctx, repo := r.Context(), carRequest(r).aiCar
	saved, err := repo.PartsPlan(ctx)
	if err != nil {
		handleError(w, r, err)
		return
	}
	car, err := repo.Car(ctx)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sanitize := func(text string) string { return withoutCarIdentifiers(text, car.VIN, car.Plate) }
	input := ai.PartsCompareInput{CarName: sanitize(car.Name), CarSpec: sanitize(car.Spec), OdometerKm: car.OdometerKm, Zone: request.Zone}
	for _, part := range saved {
		if part.Zone != request.Zone || strings.ToLower(part.Name) != strings.ToLower(name) ||
			part.Side != request.Side || part.Axle != request.Axle {
			continue
		}
		input.Name = sanitize(part.Name)
		input.Candidates = append(input.Candidates, ai.PartsCompareCandidate{
			Manufacturer: sanitize(part.Manufacturer), SKU: sanitize(part.SKU), Tier: part.Tier, AmountKopecks: part.Amount,
		})
		if len(input.Candidates) > 8 {
			break
		}
	}
	result, _, err := a.ai.CompareParts(ctx, aiScope(r), input)
	sendWave2AIResult(w, r, result, err, "candidates")
}
