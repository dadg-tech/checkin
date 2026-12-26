package httpapi

import (
	"errors"
	"net/http"
	"regexp"
	"slices"
	"strings"

	"checkin/server/internal/ai"
	"checkin/server/internal/domain"
)

type wave2Consent struct {
	Consent bool `json:"consent"`
}

func requireWave2Consent(w http.ResponseWriter, consent bool) bool {
	if !consent {
		sendError(w, http.StatusBadRequest, "validation_error", "Подтвердите отправку данных для обработки ИИ.", "consent")
	}
	return consent
}

func sendWave2AIResult(w http.ResponseWriter, r *http.Request, result any, err error, field string) {
	var validation *domain.ValidationError
	switch {
	case err == nil:
		sendJSON(w, http.StatusOK, result)
	case errors.As(err, &validation):
		handleError(w, r, err)
	case errors.Is(err, ai.ErrDisabled):
		sendError(w, http.StatusServiceUnavailable, "ai_disabled", "ИИ не подключён.", "")
	default:
		sendDocumentAIError(w, err, field)
	}
}

func (a *aiAPI) draftSymptomAI(w http.ResponseWriter, r *http.Request) {
	if !a.requireDocumentAI(w, r, false) {
		return
	}
	var request struct {
		wave2Consent
		Text string `json:"text"`
	}
	if !decodeJSON(w, r, &request) {
		return
	}
	text, ok := validateDocumentAIText(w, request.Consent, request.Text, "text", domain.MaxSymptomNote)
	if !ok {
		return
	}
	car, err := carRequest(r).aiCar.Car(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	if text != withoutCarIdentifiers(text, car.VIN, car.Plate) {
		sendDocumentAIError(w, ai.ErrPIIRejected, "text")
		return
	}
	result, _, err := a.ai.DraftSymptom(r.Context(), aiScope(r), ai.SymptomDraftInput{
		CarName:    withoutCarIdentifiers(car.Name, car.VIN, car.Plate),
		CarSpec:    withoutCarIdentifiers(car.Spec, car.VIN, car.Plate),
		OdometerKm: car.OdometerKm, Text: text,
	})
	sendWave2AIResult(w, r, result, err, "text")
}

func (a *aiAPI) workshopBriefAI(w http.ResponseWriter, r *http.Request) {
	if !a.requireDocumentAI(w, r, true) {
		return
	}
	var request wave2Consent
	if !decodeJSON(w, r, &request) || !requireWave2Consent(w, request.Consent) {
		return
	}
	input, err := workshopBriefContext(r)
	if err != nil {
		handleError(w, r, err)
		return
	}
	result, _, err := a.ai.BuildWorkshopBrief(r.Context(), aiScope(r), input)
	sendWave2AIResult(w, r, result, err, "")
}

func workshopBriefContext(r *http.Request) (ai.WorkshopBriefInput, error) {
	ctx, repo := r.Context(), carRequest(r).aiCar
	car, err := repo.Car(ctx)
	if err != nil {
		return ai.WorkshopBriefInput{}, err
	}
	symptoms, err := repo.Symptoms(ctx)
	if err != nil {
		return ai.WorkshopBriefInput{}, err
	}
	issues, err := repo.Issues(ctx, "open")
	if err != nil {
		return ai.WorkshopBriefInput{}, err
	}
	serviceMap, err := repo.ServiceMap(ctx)
	if err != nil {
		return ai.WorkshopBriefInput{}, err
	}
	assignments := make(map[string]map[int64][]domain.ServiceZone)
	for _, assignment := range serviceMap.Assignments {
		switch assignment.Target {
		case "symptom", "issue", "log":
			if assignments[assignment.Target] == nil {
				assignments[assignment.Target] = make(map[int64][]domain.ServiceZone)
			}
			assignments[assignment.Target][assignment.ID] = assignment.Zones
		}
	}

	var input ai.WorkshopBriefInput
	zones := make(map[domain.ServiceZone]bool)
	entry := func(target string, id int64, text, date string) ai.WorkshopEntry {
		assigned := assignments[target][id]
		for _, zone := range assigned {
			zones[zone] = true
		}
		return ai.WorkshopEntry{Text: withoutCarIdentifiers(text, car.VIN, car.Plate), Date: date, Zones: assigned}
	}
	for _, symptom := range symptoms[:min(15, len(symptoms))] {
		input.Symptoms = append(input.Symptoms, entry("symptom", symptom.ID, symptom.Note, symptom.Date))
	}
	for _, issue := range issues[:min(15, len(issues))] {
		input.OpenIssues = append(input.OpenIssues, entry("issue", issue.ID, strings.TrimSpace(issue.Title+"\n"+issue.Description), issue.ReportedDate))
	}
	today := domain.Today()
	for _, log := range serviceMap.Logs {
		if (log.Kind != domain.LogService && log.Kind != domain.LogRepair) || log.DoneDate > today {
			continue
		}
		assigned := assignments["log"][log.ID]
		if !slices.ContainsFunc(assigned, func(zone domain.ServiceZone) bool { return zones[zone] }) {
			continue
		}
		input.ServiceLogs = append(input.ServiceLogs, ai.WorkshopEntry{
			Text: withoutCarIdentifiers(log.Title, car.VIN, car.Plate), Date: log.DoneDate, Zones: assigned,
		})
		if len(input.ServiceLogs) == 15 {
			break
		}
	}
	return input, nil
}

func (a *aiAPI) categorizeBankAI(w http.ResponseWriter, r *http.Request) {
	if !requireRUBSource(w, r) {
		return
	}
	if !a.requireDocumentAI(w, r, true) {
		return
	}
	var request struct {
		wave2Consent
		ai.BankCategorizeInput
	}
	if !decodeJSON(w, r, &request) || !requireWave2Consent(w, request.Consent) {
		return
	}
	result, _, err := a.ai.CategorizeBankMerchants(r.Context(), aiScope(r), request.BankCategorizeInput)
	sendWave2AIResult(w, r, result, err, "items")
}

func (a *aiAPI) saleListingAI(w http.ResponseWriter, r *http.Request) {
	if !a.requireDocumentAI(w, r, true) {
		return
	}
	var request wave2Consent
	if !decodeJSON(w, r, &request) || !requireWave2Consent(w, request.Consent) {
		return
	}
	ctx, repo := r.Context(), carRequest(r).aiCar
	book, err := repo.ServiceBook(ctx)
	if err != nil {
		handleError(w, r, err)
		return
	}
	passport, err := repo.CarPassport(ctx)
	if err != nil {
		handleError(w, r, err)
		return
	}
	today := domain.Today()
	from := passport.Ownership.ReceivedDate
	if from == "" {
		from = passport.Ownership.PurchaseDate
	}
	sanitize := func(text string) string {
		return withoutCarIdentifiers(text, book.Car.VIN, book.Car.Plate)
	}
	input := ai.SaleListingInput{
		CarName: sanitize(book.Car.Name), CarSpec: sanitize(book.Car.Spec), OdometerKm: book.Car.OdometerKm,
		OwnershipFrom: from, OwnershipTo: today,
	}
	for _, work := range book.Works {
		// A generic attachment only proves there is a file, not what it contains.
		if (work.Evidence != "qr" && work.Evidence != "receipt") || work.DoneDate > today {
			continue
		}
		input.ServiceLogs = append(input.ServiceLogs, ai.AuditServiceLog{
			Title: sanitize(work.Title), Date: work.DoneDate, OdometerKm: work.OdometerKm,
		})
		if len(input.ServiceLogs) == 25 {
			break
		}
	}
	result, _, err := a.ai.DraftSaleListing(ctx, aiScope(r), input)
	sendWave2AIResult(w, r, result, err, "")
}

func withoutCarIdentifiers(text string, identifiers ...string) string {
	for _, id := range identifiers {
		compact := strings.Join(strings.Fields(strings.ReplaceAll(id, "-", " ")), "")
		if compact == "" {
			continue
		}
		parts := make([]string, 0, len([]rune(compact)))
		for _, r := range compact {
			parts = append(parts, regexp.QuoteMeta(string(r)))
		}
		if re, err := regexp.Compile("(?i)" + strings.Join(parts, `[\s-]*`)); err == nil {
			text = re.ReplaceAllString(text, "[скрыто]")
		}
	}
	return text
}
