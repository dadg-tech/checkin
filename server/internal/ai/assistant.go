package ai

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"checkin/server/internal/domain"
)

var ErrAssistantHistory = errors.New("invalid assistant history")

type AssistantTurn struct {
	Question string `json:"question"`
	Answer   string `json:"answer"`
}

type AssistantRequest struct {
	Consent  bool            `json:"consent"`
	Question string          `json:"question"`
	Facts    string          `json:"facts"`
	History  []AssistantTurn `json:"history,omitempty"`
}

type AssistantActionDraft struct {
	Kind  string             `json:"kind"`
	Label string             `json:"label"`
	Title string             `json:"title"`
	Note  string             `json:"note,omitempty"`
	Zone  domain.ServiceZone `json:"zone,omitempty"`
}

type AssistantResponse struct {
	Answer  string                 `json:"answer"`
	Actions []AssistantActionDraft `json:"actions,omitempty"`
}

func (s *Service) AskAssistant(ctx context.Context, scope Scope, input AssistantRequest) (AssistantResponse, error) {
	if !s.HasAssistant() {
		return AssistantResponse{}, ErrDisabled
	}
	if len(input.History) > 4 {
		return AssistantResponse{}, ErrAssistantHistory
	}
	if ContainsDocumentPII(input.Question) || ContainsDocumentPII(input.Facts) {
		return AssistantResponse{}, ErrPIIRejected
	}
	for _, turn := range input.History {
		if !validAssistantText(turn.Question, 1200) || !validAssistantText(turn.Answer, 1200) {
			return AssistantResponse{}, ErrAssistantHistory
		}
		if ContainsDocumentPII(turn.Question) || ContainsDocumentPII(turn.Answer) {
			return AssistantResponse{}, ErrPIIRejected
		}
	}
	excerpt, _ := json.Marshal(struct {
		Facts    string          `json:"facts"`
		History  []AssistantTurn `json:"history,omitempty"`
		Question string          `json:"question"`
	}{input.Facts, input.History, input.Question})
	spec := callSpec{feature: "assistant", model: s.config.AssistantModel, bucket: domain.AIQuotaText, timeout: 25 * time.Second}
	var result AssistantResponse
	_, err := s.chatJSON(ctx, scope, spec, assistantPrompt, string(excerpt), 1200, func(raw []byte) error {
		if decodeDocumentJSON(raw, &result) != nil || !validAssistantText(result.Answer, 5000) || ContainsDocumentPII(result.Answer) {
			return ErrUpstream
		}
		drafts := result.Actions[:0]
		for _, action := range result.Actions {
			action.Label = strings.TrimSpace(action.Label)
			action.Title = strings.TrimSpace(action.Title)
			action.Note = strings.TrimSpace(action.Note)
			if action.valid() {
				drafts = append(drafts, action)
				if len(drafts) == 3 {
					break
				}
			}
		}
		result.Actions = drafts
		result.Answer = strings.TrimSpace(result.Answer)
		return nil
	})
	return result, err
}

func validAssistantText(text string, limit int) bool {
	return strings.TrimSpace(text) != "" && utf8.RuneCountInString(text) <= limit
}

func (action AssistantActionDraft) valid() bool {
	switch action.Kind {
	case "reminder", "symptom", "part_plan":
	default:
		return false
	}
	return validAssistantText(action.Label, 80) && validAssistantText(action.Title, 160) &&
		utf8.RuneCountInString(action.Note) <= 1200 &&
		!ContainsDocumentPII(action.Label) && !ContainsDocumentPII(action.Title) && !ContainsDocumentPII(action.Note) &&
		(action.Zone == "" || domain.ValidateServiceZones([]domain.ServiceZone{action.Zone}) == nil)
}
