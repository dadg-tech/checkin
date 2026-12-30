package httpapi

import (
	"net/http"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func (a *maintenanceAPI) registerParts(registerCar func(string, ...carRoute)) {
	registerCar("/parts-plan", carRead("GET", a.partsPlan))
	registerCar("/parts-plan/{id}", carManage("PUT", a.savePartCandidate), carManage("DELETE", a.deletePartCandidate))
	registerCar("/parts", carRead("GET", a.parts))
	registerCar("/parts/{id}", carManage("PUT", a.savePart), carManage("DELETE", a.deletePart))
}

func (a *maintenanceAPI) parts(w http.ResponseWriter, r *http.Request) {
	parts, err := carRequest(r).partsWarranty.Parts(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, itemList[store.InstalledPart]{parts})
}

func (a *maintenanceAPI) savePart(w http.ResponseWriter, r *http.Request) {
	var input store.PartInput
	if !decodeJSON(w, r, &input, "amountKopecks") {
		return
	}
	if err := carRequest(r).partsWarranty.SavePart(r.Context(), r.PathValue("id"), input); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *maintenanceAPI) deletePart(w http.ResponseWriter, r *http.Request) {
	if err := carRequest(r).partsWarranty.DeletePart(r.Context(), r.PathValue("id")); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *maintenanceAPI) partsPlan(w http.ResponseWriter, r *http.Request) {
	plan, err := carRequest(r).partsWarranty.PartsPlan(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, itemList[store.PartCandidate]{plan})
}

func (a *maintenanceAPI) savePartCandidate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		store.PartCandidateInput
		PurchaseURL *string                       `json:"purchaseUrl"`
		Amount      nullableField[domain.Kopecks] `json:"amountKopecks"`
		Tier        *string                       `json:"tier"`
	}
	if !decodeJSON(w, r, &body, "amountKopecks") {
		return
	}
	input := body.PartCandidateInput
	input.Amount, input.AmountSet = body.Amount.Value, body.Amount.Set
	input.PurchaseURLSet, input.TierSet = body.PurchaseURL != nil, body.Tier != nil
	applyValue(&input.PurchaseURL, body.PurchaseURL)
	applyValue(&input.Tier, body.Tier)
	if err := carRequest(r).partsWarranty.SavePartCandidate(r.Context(), r.PathValue("id"), input); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *maintenanceAPI) deletePartCandidate(w http.ResponseWriter, r *http.Request) {
	if err := carRequest(r).partsWarranty.DeletePartCandidate(r.Context(), r.PathValue("id")); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
