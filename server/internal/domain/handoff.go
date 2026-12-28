package domain

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"
	"unicode/utf8"
)

type HandoffStatus string

const (
	HandoffRequested HandoffStatus = "requested"
	HandoffEstimated HandoffStatus = "estimated"
	HandoffApproved  HandoffStatus = "approved"
	HandoffInvoiced  HandoffStatus = "invoiced"
	HandoffConfirmed HandoffStatus = "confirmed"
	HandoffRevoked   HandoffStatus = "revoked"
)

type HandoffConsentField string

const (
	ConsentSymptoms         HandoffConsentField = "symptoms"
	ConsentSelectedTasks    HandoffConsentField = "selected_tasks"
	ConsentVehicleModelHint HandoffConsentField = "vehicle_model_hint"
	ConsentVIN              HandoffConsentField = "vin"
	ConsentPlate            HandoffConsentField = "plate"
)

type HandoffLineKind string

const (
	HandoffLineLabor HandoffLineKind = "labor"
	HandoffLineParts HandoffLineKind = "parts"
)

type HandoffLineDecision string

const (
	HandoffApprove HandoffLineDecision = "approved"
	HandoffDefer   HandoffLineDecision = "deferred"
	HandoffReject  HandoffLineDecision = "rejected"
)

var (
	ErrHandoffRevoked             = errors.New("workshop handoff consent revoked")
	ErrHandoffConflict            = errors.New("workshop handoff conflict")
	ErrHandoffReapprovalRequired  = errors.New("workshop handoff reapproval required")
	ErrHandoffAlreadyConfirmed    = errors.New("workshop handoff already confirmed")
	ErrHandoffIdempotencyConflict = errors.New("workshop handoff idempotency conflict")
	ErrHandoffInvoiceChanged      = errors.New("workshop handoff invoice changed")
	ErrHandoffSnapshotChanged     = errors.New("workshop handoff snapshot changed")
)

// HandoffConsentScope is persisted in consent_scope_json. Only fields listed
// in Scope may carry a value; private notes and historical prices have no
// fields here and can never be exported or stored.
type HandoffConsentScope struct {
	Scope         []HandoffConsentField `json:"scope"`
	ModelHint     string                `json:"modelHint,omitempty"`
	VIN           string                `json:"vin,omitempty"`
	Plate         string                `json:"plate,omitempty"`
	Symptoms      []string              `json:"symptoms,omitempty"`
	SelectedTasks []string              `json:"selectedTasks,omitempty"`
}

func (scope *HandoffConsentScope) UnmarshalJSON(data []byte) error {
	trimmed := strings.TrimSpace(string(data))
	if strings.HasPrefix(trimmed, "[") {
		var fields []HandoffConsentField
		if err := json.Unmarshal(data, &fields); err != nil {
			return err
		}
		scope.Scope = fields
		return nil
	}
	type plain HandoffConsentScope
	var parsed plain
	if err := json.Unmarshal(data, &parsed); err != nil {
		return err
	}
	*scope = HandoffConsentScope(parsed)
	return nil
}

type CreateHandoffInput struct {
	WorkshopName           string                `json:"workshopName"`
	Workshop               string                `json:"workshop"`
	ConsentScope           []HandoffConsentField `json:"consentScope"`
	VehicleModelHint       string                `json:"vehicleModelHint"`
	VIN                    string                `json:"vin"`
	Plate                  string                `json:"plate"`
	Symptoms               []string              `json:"symptoms"`
	SelectedTasks          []string              `json:"selectedTasks"`
	PrivateNotes           string                `json:"privateNotes"`
	HistoricalPriceKopecks *Kopecks              `json:"historicalPriceKopecks"`
}

type HandoffLine struct {
	LineID        string          `json:"lineId"`
	Kind          HandoffLineKind `json:"kind"`
	Title         string          `json:"title"`
	AmountKopecks int64           `json:"amountKopecks"`
}

type Handoff struct {
	ID                     int64               `json:"id"`
	CarID                  int64               `json:"carId"`
	WorkshopName           string              `json:"workshopName"`
	ConsentScope           HandoffConsentScope `json:"consentScope"`
	Status                 HandoffStatus       `json:"status"`
	EstimateLines          []HandoffLine       `json:"estimateLines"`
	ApprovedLines          []HandoffLine       `json:"approvedLines"`
	InvoiceLines           []HandoffLine       `json:"invoiceLines"`
	InvoiceRef             string              `json:"invoiceRef"`
	ServiceLogID           *int64              `json:"serviceLogId"`
	ExpenseID              *int64              `json:"expenseId"`
	IdempotencyKey         string              `json:"idempotencyKey,omitempty"`
	CreatedAt              string              `json:"createdAt"`
	UpdatedAt              string              `json:"updatedAt"`
	EstimateTotalKopecks   int64               `json:"estimateTotalKopecks"`
	ApprovedTotalKopecks   int64               `json:"approvedTotalKopecks"`
	InvoiceTotalKopecks    int64               `json:"invoiceTotalKopecks"`
	InvoiceVarianceKopecks int64               `json:"invoiceVarianceKopecks"`
	EstimateDigest         string              `json:"estimateDigest,omitempty"`
	InvoiceLinesDigest     string              `json:"invoiceLinesDigest,omitempty"`
	InvoiceDigest          string              `json:"invoiceDigest,omitempty"`
	UnapprovedLineIDs      []string            `json:"unapprovedLineIds,omitempty"`
}

func validConsentField(field HandoffConsentField) bool {
	switch field {
	case ConsentSymptoms, ConsentSelectedTasks, ConsentVehicleModelHint, ConsentVIN, ConsentPlate:
		return true
	default:
		return false
	}
}

// ScopedHandoffRequest validates the owner's request and copies only fields
// enabled by consent. VIN and plate require explicit opt-in.
func (input CreateHandoffInput) ScopedHandoffRequest() (HandoffConsentScope, error) {
	scope := make([]HandoffConsentField, 0, len(input.ConsentScope))
	for _, field := range input.ConsentScope {
		if !validConsentField(field) {
			return HandoffConsentScope{}, &ValidationError{Field: "consentScope", Message: "Выберите допустимые поля согласия."}
		}
		if !slices.Contains(scope, field) {
			scope = append(scope, field)
		}
	}
	allow := func(field HandoffConsentField) bool { return slices.Contains(scope, field) }
	consent := HandoffConsentScope{Scope: scope}
	if allow(ConsentVehicleModelHint) {
		consent.ModelHint = strings.TrimSpace(input.VehicleModelHint)
	}
	if allow(ConsentVIN) {
		consent.VIN = strings.TrimSpace(input.VIN)
	}
	if allow(ConsentPlate) {
		consent.Plate = strings.TrimSpace(input.Plate)
	}
	if allow(ConsentSymptoms) {
		consent.Symptoms = nonEmptyStrings(input.Symptoms)
	}
	if allow(ConsentSelectedTasks) {
		consent.SelectedTasks = nonEmptyStrings(input.SelectedTasks)
	}
	return consent, nil
}

func nonEmptyStrings(values []string) []string {
	out := make([]string, 0, len(values))
	for _, value := range values {
		if value = strings.TrimSpace(value); value != "" {
			out = append(out, value)
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func ValidateCreateHandoff(input CreateHandoffInput) (HandoffConsentScope, error) {
	name := strings.TrimSpace(input.WorkshopName)
	if name == "" {
		name = strings.TrimSpace(input.Workshop)
	}
	if name == "" {
		return HandoffConsentScope{}, &ValidationError{Field: "workshopName", Message: "Укажите название мастерской."}
	}
	if err := ValidateLength("workshopName", name, 120); err != nil {
		return HandoffConsentScope{}, err
	}
	consent, err := input.ScopedHandoffRequest()
	if err != nil {
		return HandoffConsentScope{}, err
	}
	if err := ValidateLength("vin", consent.VIN, 32); err != nil {
		return HandoffConsentScope{}, err
	}
	if err := ValidateLength("plate", consent.Plate, 24); err != nil {
		return HandoffConsentScope{}, err
	}
	if err := ValidateLength("vehicleModelHint", consent.ModelHint, 120); err != nil {
		return HandoffConsentScope{}, err
	}
	return consent, nil
}

// ValidateHandoffLines verifies line identity, composition and non-negative
// integer kopeck amounts, returning their total.
func ValidateHandoffLines(lines []HandoffLine) (int64, error) {
	if len(lines) == 0 {
		return 0, &ValidationError{Field: "lines", Message: "Добавьте хотя бы одну позицию."}
	}
	if len(lines) > 200 {
		return 0, &ValidationError{Field: "lines", Message: "Укажите не более 200 позиций."}
	}
	seen := make(map[string]bool, len(lines))
	var total int64
	for _, line := range lines {
		id := strings.TrimSpace(line.LineID)
		if id == "" {
			return 0, &ValidationError{Field: "lines", Message: "У каждой позиции должен быть lineId."}
		}
		if err := ValidateLength("lines", id, 120); err != nil {
			return 0, err
		}
		if seen[id] {
			return 0, &ValidationError{Field: "lines", Message: "Идентификаторы позиций должны быть уникальными."}
		}
		seen[id] = true
		if line.Kind != HandoffLineLabor && line.Kind != HandoffLineParts {
			return 0, &ValidationError{Field: "lines", Message: "Укажите вид позиции: labor или parts."}
		}
		title := strings.TrimSpace(line.Title)
		if title == "" {
			return 0, &ValidationError{Field: "lines", Message: "Укажите название позиции."}
		}
		if err := ValidateLength("lines", title, 200); err != nil {
			return 0, err
		}
		if line.AmountKopecks < 0 || line.AmountKopecks > math.MaxInt64-total {
			return 0, &ValidationError{Field: "lines", Message: "Укажите неотрицательную сумму в копейках."}
		}
		total += line.AmountKopecks
	}
	return total, nil
}

func HandoffLinesTotal(lines []HandoffLine) int64 {
	var total int64
	for _, line := range lines {
		if line.AmountKopecks > 0 && line.AmountKopecks <= math.MaxInt64-total {
			total += line.AmountKopecks
		}
	}
	return total
}

func validateHandoffLineSet(lines []HandoffLine) ([]HandoffLine, error) {
	total, err := ValidateHandoffLines(lines)
	if err != nil {
		return nil, err
	}
	_ = total
	out := make([]HandoffLine, len(lines))
	for i, line := range lines {
		out[i] = HandoffLine{
			LineID: strings.TrimSpace(line.LineID), Kind: line.Kind,
			Title: strings.TrimSpace(line.Title), AmountKopecks: line.AmountKopecks,
		}
	}
	return out, nil
}

func NormalizeHandoffLines(lines []HandoffLine) ([]HandoffLine, error) {
	return validateHandoffLineSet(lines)
}

func ValidateHandoffInvoice(invoiceRef string, lines []HandoffLine) (string, []HandoffLine, error) {
	ref := strings.TrimSpace(invoiceRef)
	if ref == "" {
		return "", nil, &ValidationError{Field: "invoiceRef", Message: "Укажите номер счёта."}
	}
	if err := ValidateLength("invoiceRef", ref, 120); err != nil {
		return "", nil, err
	}
	normalized, err := validateHandoffLineSet(lines)
	if err != nil {
		return "", nil, err
	}
	return ref, normalized, nil
}

// DecideHandoffLines requires an explicit decision for every estimate line and
// returns the approved snapshot.
func DecideHandoffLines(lines []HandoffLine, decisions map[string]HandoffLineDecision) ([]HandoffLine, error) {
	approved := make([]HandoffLine, 0, len(lines))
	for _, line := range lines {
		decision, ok := decisions[line.LineID]
		if !ok {
			return nil, &ValidationError{Field: "decisions", Message: fmt.Sprintf("Нужно явно выбрать действие для позиции %s.", line.LineID)}
		}
		switch decision {
		case HandoffApprove:
			approved = append(approved, line)
		case HandoffDefer, HandoffReject:
		default:
			return nil, &ValidationError{Field: "decisions", Message: "Выберите approved, deferred или rejected для каждой позиции."}
		}
	}
	if _, err := ValidateHandoffLines(orDefaultLines(approved)); err != nil && len(approved) > 0 {
		return nil, err
	}
	return approved, nil
}

func orDefaultLines(lines []HandoffLine) []HandoffLine {
	if lines == nil {
		return []HandoffLine{}
	}
	return lines
}

// EstimateLinesDigest fingerprints the estimate line snapshot the owner is
// approving, including line IDs, titles and amounts.
func EstimateLinesDigest(lines []HandoffLine) string {
	return handoffLinesDigest("estimate", lines)
}

// InvoiceLinesDigest fingerprints the invoice line snapshot the owner is
// approving, including line IDs, titles and amounts.
func InvoiceLinesDigest(lines []HandoffLine) string {
	return handoffLinesDigest("invoice", lines)
}

func handoffLinesDigest(stage string, lines []HandoffLine) string {
	payload, _ := json.Marshal(struct {
		Stage string        `json:"stage"`
		Lines []HandoffLine `json:"lines"`
	}{Stage: stage, Lines: orDefaultLines(lines)})
	sum := sha256.Sum256(payload)
	return fmt.Sprintf("sha256:%x", sum)
}

// HandoffInvoiceDigest fingerprints the exact invoice snapshot the owner
// reviewed. Confirmation must echo it so a later invoice edit cannot reuse an
// earlier approval, even when line IDs stay the same.
func HandoffInvoiceDigest(invoiceRef string, lines []HandoffLine) string {
	payload, _ := json.Marshal(struct {
		InvoiceRef string        `json:"invoiceRef"`
		Lines      []HandoffLine `json:"lines"`
	}{InvoiceRef: invoiceRef, Lines: orDefaultLines(lines)})
	sum := sha256.Sum256(payload)
	return fmt.Sprintf("sha256:%x", sum)
}

// UnapprovedInvoiceLineIDs lists invoice lines that were not explicitly
// approved with the same id, kind, title and amount. Added, repriced or
// replaced lines require a new owner decision.
func UnapprovedInvoiceLineIDs(approved, invoice []HandoffLine) []string {
	approvedByID := make(map[string]HandoffLine, len(approved))
	for _, line := range approved {
		approvedByID[line.LineID] = line
	}
	var unapproved []string
	for _, line := range invoice {
		approvedLine, ok := approvedByID[line.LineID]
		if !ok || approvedLine.Kind != line.Kind || approvedLine.Title != line.Title || approvedLine.AmountKopecks != line.AmountKopecks {
			unapproved = append(unapproved, line.LineID)
		}
	}
	return unapproved
}

func ValidateHandoffConfirmation(handoff Handoff, acceptUnapproved []string, expectedInvoiceDigest string) error {
	switch handoff.Status {
	case HandoffRevoked:
		return ErrHandoffRevoked
	case HandoffConfirmed:
		return ErrHandoffAlreadyConfirmed
	case HandoffInvoiced:
	default:
		return ErrHandoffConflict
	}
	if _, _, err := ValidateHandoffInvoice(handoff.InvoiceRef, handoff.InvoiceLines); err != nil {
		return err
	}
	total, err := ValidateHandoffLines(handoff.InvoiceLines)
	if err != nil {
		return err
	}
	if total <= 0 {
		return &ValidationError{Field: "invoiceLines", Message: "Сумма счёта должна быть больше нуля."}
	}
	accepted := make(map[string]bool, len(acceptUnapproved))
	for _, id := range acceptUnapproved {
		accepted[strings.TrimSpace(id)] = true
	}
	for _, id := range UnapprovedInvoiceLineIDs(handoff.ApprovedLines, handoff.InvoiceLines) {
		if !accepted[id] {
			return ErrHandoffReapprovalRequired
		}
	}
	if strings.TrimSpace(expectedInvoiceDigest) != HandoffInvoiceDigest(handoff.InvoiceRef, handoff.InvoiceLines) {
		return ErrHandoffInvoiceChanged
	}
	return nil
}

func ValidateHandoffIdempotencyKey(key string) error {
	key = strings.TrimSpace(key)
	if key == "" || utf8.RuneCountInString(key) > 128 {
		return &ValidationError{Field: "Idempotency-Key", Message: "Укажите непустой ключ записи до 128 символов."}
	}
	return nil
}

// HandoffServiceLogInput builds the repair record created on confirmation.
func HandoffServiceLogInput(handoff Handoff, doneDate string) CreateServiceLogInput {
	titles := make([]string, 0, len(handoff.InvoiceLines))
	for _, line := range handoff.InvoiceLines {
		if title := strings.TrimSpace(line.Title); title != "" {
			titles = append(titles, title)
		}
	}
	title := truncateRunes(strings.Join(titles, "; "), 120)
	comment := truncateRunes("Workshop ref: "+strings.TrimSpace(handoff.InvoiceRef), 500)
	total := Kopecks(HandoffLinesTotal(handoff.InvoiceLines))
	category := Service
	return CreateServiceLogInput{
		Kind:  LogRepair,
		Title: title,
		WorkInput: WorkInput{
			DoneDate:        doneDate,
			Amount:          &total,
			ExpenseCategory: &category,
			Comment:         comment,
		},
	}
}

func truncateRunes(value string, limit int) string {
	if utf8.RuneCountInString(value) <= limit {
		return value
	}
	return string([]rune(value)[:limit])
}
