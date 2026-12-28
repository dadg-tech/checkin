package domain

import (
	"strings"
	"time"
	"unicode/utf8"
)

type IncidentType string

const (
	IncidentAccident  IncidentType = "accident"
	IncidentGlass     IncidentType = "glass"
	IncidentTheft     IncidentType = "theft"
	IncidentVandalism IncidentType = "vandalism"
	IncidentWeather   IncidentType = "weather"
	IncidentOther     IncidentType = "other"
)

func (t IncidentType) Valid() bool {
	switch t {
	case IncidentAccident, IncidentGlass, IncidentTheft, IncidentVandalism, IncidentWeather, IncidentOther:
		return true
	}
	return false
}

type ClaimStatus string

const (
	ClaimDraft    ClaimStatus = "draft"
	ClaimReported ClaimStatus = "reported"
	ClaimAdjuster ClaimStatus = "adjuster"
	ClaimApproved ClaimStatus = "approved"
	ClaimPaid     ClaimStatus = "paid"
	ClaimRepaired ClaimStatus = "repaired"
	ClaimClosed   ClaimStatus = "closed"
)

func (s ClaimStatus) Valid() bool {
	switch s {
	case ClaimDraft, ClaimReported, ClaimAdjuster, ClaimApproved, ClaimPaid, ClaimRepaired, ClaimClosed:
		return true
	}
	return false
}

type IncidentChecklistItem struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Done  bool   `json:"done"`
}

type incidentTemplateItem struct {
	key   string
	label string
}

var incidentTemplateCommon = []incidentTemplateItem{
	{"safety", "Обеспечьте безопасность и при необходимости вызовите ГИБДД или экстренные службы"},
	{"scene", "Сфотографируйте место происшествия, повреждения и государственные номера"},
	{"details", "Обменяйтесь контактами и данными страховки с участниками"},
	{"insurer", "Сообщите в страховую компанию и уточните сроки обращения"},
	{"documents", "Соберите справки, постановления и копии документов"},
}

var incidentTemplateByType = map[IncidentType][]incidentTemplateItem{
	IncidentAccident: {
		{"police_report", "Получите справку о ДТП или постановление по делу"},
		{"witnesses", "Запишите контакты свидетелей и номер экипажа"},
	},
	IncidentGlass: {
		{"glass_terms", "Проверьте условия стекольного покрытия в полисе"},
		{"quote", "Получите смету на замену или ремонт стекла"},
	},
	IncidentTheft: {
		{"police_report", "Подайте заявление о хищении и получите талон-уведомление"},
		{"vehicle_documents", "Подготовьте комплект ключей и документов на автомобиль"},
	},
	IncidentVandalism: {
		{"police_report", "Подайте заявление о повреждении имущества"},
		{"photos", "Сделайте общие и детальные фотографии повреждений"},
	},
	IncidentWeather: {
		{"weather_certificate", "Запросите справку о погодных условиях в день происшествия"},
		{"photos", "Сохраните фотографии повреждений до уборки и ремонта"},
	},
	IncidentOther: {
		{"circumstances", "Опишите обстоятельства и сохраните подтверждающие документы"},
	},
}

// EmergencyChecklist returns a fresh, server-defined checklist for an incident type.
func EmergencyChecklist(t IncidentType) []IncidentChecklistItem {
	items := make([]IncidentChecklistItem, 0, len(incidentTemplateCommon)+len(incidentTemplateByType[t]))
	add := func(template []incidentTemplateItem) {
		for _, item := range template {
			items = append(items, IncidentChecklistItem{Key: item.key, Label: item.label})
		}
	}
	add(incidentTemplateCommon)
	add(incidentTemplateByType[t])
	return items
}

type IncidentCaseInput struct {
	IncidentDate         string                  `json:"incidentDate"`
	IncidentType         IncidentType            `json:"incidentType"`
	Title                string                  `json:"title"`
	LocationNote         string                  `json:"locationNote"`
	InsurancePolicyID    *int64                  `json:"insurancePolicyId"`
	ClaimNumber          string                  `json:"claimNumber"`
	ClaimStatus          ClaimStatus             `json:"claimStatus"`
	EstimatedDamageMinor *int64                  `json:"estimatedDamageMinor"`
	PayoutMinor          *int64                  `json:"payoutMinor"`
	Checklist            []IncidentChecklistItem `json:"checklist"`
	Notes                string                  `json:"notes"`
	LinkedExpenseID      *int64                  `json:"linkedExpenseId"`
	LinkedServiceLogID   *int64                  `json:"linkedServiceLogId"`
}

type IncidentCase struct {
	ID                   int64                   `json:"id"`
	CarID                int64                   `json:"carId"`
	UserID               int64                   `json:"userId"`
	IncidentDate         string                  `json:"incidentDate"`
	IncidentType         IncidentType            `json:"incidentType"`
	Title                string                  `json:"title"`
	LocationNote         string                  `json:"locationNote"`
	InsurancePolicyID    *int64                  `json:"insurancePolicyId"`
	ClaimNumber          string                  `json:"claimNumber"`
	ClaimStatus          ClaimStatus             `json:"claimStatus"`
	EstimatedDamageMinor *int64                  `json:"estimatedDamageMinor"`
	PayoutMinor          *int64                  `json:"payoutMinor"`
	Checklist            []IncidentChecklistItem `json:"checklist"`
	Notes                string                  `json:"notes"`
	LinkedExpenseID      *int64                  `json:"linkedExpenseId"`
	LinkedServiceLogID   *int64                  `json:"linkedServiceLogId"`
	CreatedAt            string                  `json:"createdAt"`
	UpdatedAt            string                  `json:"updatedAt"`
}

type IncidentCaseFile struct {
	ID           int64  `json:"id"`
	CaseID       int64  `json:"caseId"`
	CarID        int64  `json:"carId"`
	OriginalName string `json:"originalName"`
	MimeType     string `json:"mimeType"`
	SizeBytes    int64  `json:"sizeBytes"`
	CreatedAt    string `json:"createdAt"`
	FilePath     string `json:"-"`
}

type IncidentChecklistProgress struct {
	Done  int                     `json:"done"`
	Total int                     `json:"total"`
	Items []IncidentChecklistItem `json:"items"`
}

type IncidentPolicyRef struct {
	ID           int64               `json:"id"`
	Company      string              `json:"company"`
	PolicyNumber string              `json:"policyNumber"`
	Kind         InsurancePolicyKind `json:"kind"`
	StartDate    string              `json:"startDate"`
	EndDate      string              `json:"endDate"`
}

type IncidentExpenseSummary struct {
	ID             int64    `json:"id"`
	EntryDate      string   `json:"entryDate"`
	Category       Category `json:"category"`
	AmountKopecks  int64    `json:"amountKopecks"`
	LedgerCurrency string   `json:"ledgerCurrency"`
}

type IncidentServiceSummary struct {
	ID            int64  `json:"id"`
	Kind          string `json:"kind"`
	Title         string `json:"title"`
	DoneDate      string `json:"doneDate"`
	OdometerKm    *int64 `json:"odometerKm"`
	AmountKopecks *int64 `json:"amountKopecks"`
}

type IncidentDossier struct {
	GeneratedAt       string                    `json:"generatedAt"`
	Incident          IncidentCase              `json:"incident"`
	Policy            *IncidentPolicyRef        `json:"policy,omitempty"`
	ChecklistProgress IncidentChecklistProgress `json:"checklistProgress"`
	Files             []IncidentCaseFile        `json:"files"`
	LinkedExpense     *IncidentExpenseSummary   `json:"linkedExpense,omitempty"`
	LinkedService     *IncidentServiceSummary   `json:"linkedService,omitempty"`
}

func (in *IncidentCaseInput) Normalize() error {
	in.IncidentDate = strings.TrimSpace(in.IncidentDate)
	date, err := time.Parse(time.DateOnly, in.IncidentDate)
	if err != nil || date.Format(time.DateOnly) != in.IncidentDate {
		return &ValidationError{Field: "incidentDate", Message: "Укажите дату происшествия в формате ГГГГ-ММ-ДД."}
	}
	if !in.IncidentType.Valid() {
		return &ValidationError{Field: "incidentType", Message: "Выберите тип происшествия."}
	}
	in.Title = strings.TrimSpace(in.Title)
	if in.Title == "" || utf8.RuneCountInString(in.Title) > 160 {
		return &ValidationError{Field: "title", Message: "Название должно содержать от 1 до 160 символов."}
	}
	in.LocationNote = strings.TrimSpace(in.LocationNote)
	if utf8.RuneCountInString(in.LocationNote) > 300 {
		return &ValidationError{Field: "locationNote", Message: "Место происшествия должно быть не длиннее 300 символов."}
	}
	in.ClaimNumber = strings.TrimSpace(in.ClaimNumber)
	if utf8.RuneCountInString(in.ClaimNumber) > 80 {
		return &ValidationError{Field: "claimNumber", Message: "Номер дела должен быть не длиннее 80 символов."}
	}
	if in.ClaimStatus == "" {
		in.ClaimStatus = ClaimDraft
	}
	if !in.ClaimStatus.Valid() {
		return &ValidationError{Field: "claimStatus", Message: "Выберите статус урегулирования."}
	}
	in.Notes = strings.TrimSpace(in.Notes)
	if utf8.RuneCountInString(in.Notes) > 4000 {
		return &ValidationError{Field: "notes", Message: "Заметки должны быть не длиннее 4000 символов."}
	}
	for _, field := range []struct {
		name  string
		value *int64
		limit int64
	}{
		{"insurancePolicyId", in.InsurancePolicyID, 0},
		{"linkedExpenseId", in.LinkedExpenseID, 0},
		{"linkedServiceLogId", in.LinkedServiceLogID, 0},
		{"estimatedDamageMinor", in.EstimatedDamageMinor, 10_000_000_000},
		{"payoutMinor", in.PayoutMinor, 10_000_000_000},
	} {
		if field.value == nil {
			continue
		}
		if field.limit == 0 {
			if *field.value <= 0 {
				return &ValidationError{Field: field.name, Message: "Укажите корректную ссылку на запись."}
			}
			continue
		}
		if *field.value < 0 || *field.value > field.limit {
			return &ValidationError{Field: field.name, Message: "Сумма должна быть в пределах допустимого диапазона."}
		}
	}
	template := EmergencyChecklist(in.IncidentType)
	provided := make(map[string]bool, len(in.Checklist))
	for _, item := range in.Checklist {
		key := strings.TrimSpace(item.Key)
		if key == "" {
			return &ValidationError{Field: "checklist", Message: "Чек-лист содержит пустой пункт."}
		}
		if _, exists := provided[key]; exists {
			return &ValidationError{Field: "checklist", Message: "Пункты чек-листа не должны повторяться."}
		}
		provided[key] = item.Done
	}
	known := make(map[string]bool, len(template))
	checklist := make([]IncidentChecklistItem, 0, len(template))
	for _, item := range template {
		known[item.Key] = true
		checklist = append(checklist, IncidentChecklistItem{Key: item.Key, Label: item.Label, Done: provided[item.Key]})
	}
	for key := range provided {
		if !known[key] {
			return &ValidationError{Field: "checklist", Message: "Чек-лист содержит неизвестный пункт."}
		}
	}
	in.Checklist = checklist
	return nil
}

func IncidentChecklistStatus(items []IncidentChecklistItem) IncidentChecklistProgress {
	progress := IncidentChecklistProgress{Total: len(items), Items: items}
	for _, item := range items {
		if item.Done {
			progress.Done++
		}
	}
	return progress
}
