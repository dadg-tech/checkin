package httpapi

import (
	"net/http"

	"checkin/server/internal/domain"
)

func (a *garageAPI) carPassport(w http.ResponseWriter, r *http.Request) {
	passport, err := carRequest(r).garage.CarPassport(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, passport)
}

func (a *garageAPI) updateCarPassport(w http.ResponseWriter, r *http.Request) {
	var input struct {
		VIN            *string                  `json:"vin"`
		Items          []domain.CarPassportItem `json:"items"`
		Profile        *domain.CarProfileInput  `json:"profile"`
		Plate          *string                  `json:"plate"`
		Engine         *string                  `json:"engine"`
		EngineNumber   *string                  `json:"engineNumber"`
		Trim           *string                  `json:"trim"`
		Color          *string                  `json:"color"`
		ProductionDate *string                  `json:"productionDate"`
		Country        *string                  `json:"country"`
		Ownership      *domain.CarOwnership     `json:"ownership"`
	}
	if !decodeJSON(w, r, &input) {
		return
	}
	if input.VIN == nil {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите поле vin.", "vin")
		return
	}
	if input.Items == nil {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите список items.", "items")
		return
	}
	passport := domain.CarPassport{VIN: *input.VIN, Items: input.Items}
	if err := domain.NormalizeCarPassport(&passport); err != nil {
		handleError(w, r, err)
		return
	}
	if profile := input.Profile; profile != nil {
		if profile.Spec == nil {
			sendError(w, http.StatusBadRequest, "validation_error", "Укажите версию машины.", "profile.spec")
			return
		}
		profile.Trim()
		if err := profile.Validate(); err != nil {
			if validation, ok := err.(*domain.ValidationError); ok {
				validation.Field = "profile." + validation.Field
			}
			handleError(w, r, err)
			return
		}
	}
	patch := domain.CarPassportDetailsChanges{
		VIN: input.VIN, Plate: input.Plate, Engine: input.Engine, EngineNumber: input.EngineNumber,
		Trim: input.Trim, Color: input.Color, ProductionDate: input.ProductionDate, Country: input.Country,
	}
	if input.Ownership != nil {
		if err := domain.NormalizeCarOwnership(input.Ownership); err != nil {
			if validation, ok := err.(*domain.ValidationError); ok {
				validation.Field = "ownership." + validation.Field
			}
			handleError(w, r, err)
			return
		}
	}
	if err := carRequest(r).garage.SaveCarPassportDocument(r.Context(), passport, patch, input.Ownership, input.Profile); err != nil {
		handleError(w, r, err)
		return
	}
	saved, err := carRequest(r).garage.CarPassport(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, saved)
}

func (a *garageAPI) updateOwnership(w http.ResponseWriter, r *http.Request) {
	var input domain.CarOwnership
	if !decodeJSON(w, r, &input, "purchasePriceKopecks", "initialOdometerKm") {
		return
	}
	if err := domain.NormalizeCarOwnership(&input); err != nil {
		handleError(w, r, err)
		return
	}
	if err := carRequest(r).garage.SaveOwnershipDetails(r.Context(), input); err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, input)
}
