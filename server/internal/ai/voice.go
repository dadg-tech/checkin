package ai

import (
	"context"
	"encoding/json"
	"strings"
	"time"
	"unicode/utf8"

	"checkin/server/internal/domain"
)

const (
	maxVoiceItems         = 8
	maxVoiceAmountKopecks = int64(10_000_000_000)
	maxVoiceLitersML      = int64(1_000_000)
	maxVoiceOdometerKm    = int64(9_999_999)
	maxVoiceCommentRunes  = 500
	maxVoicePlaceRunes    = 120
)

const voiceExpensesPrompt = voicePrompt + "\nЕсли во фразе названо место (АЗС, мойка, сервис, магазин), передай его в поле place отдельно от комментария."

func (s *Service) ParseVoiceExpenses(ctx context.Context, scope Scope, transcript string, odometerKm int64, today string) ([]domain.BatchExpenseDraft, error) {
	if !s.HasAssistant() {
		return nil, ErrDisabled
	}
	if ContainsPII(transcript) {
		return nil, ErrPIIRejected
	}
	input := map[string]any{
		"transcript": transcript, "today": today,
		"allowedCategories": []string{"fuel", "service", "wash", "parking", "insurance", "tires", "other"},
	}
	if odometerKm > 0 {
		input["latestOdometerKm"] = odometerKm
	}
	excerpt, _ := json.Marshal(input)
	spec := callSpec{
		feature: "voice_expenses", model: s.config.FastModel, bucket: domain.AIQuotaText,
		timeout: 8 * time.Second, fallback: true, schema: voiceExpensesSchema,
	}
	var drafts []domain.BatchExpenseDraft
	_, err := s.chatJSON(ctx, scope, spec, voiceExpensesPrompt, string(excerpt), 1400, func(raw []byte) error {
		var payload voiceAIPayload
		if json.Unmarshal(raw, &payload) != nil || len(payload.Items) == 0 || len(payload.Items) > maxVoiceItems {
			return ErrUpstream
		}
		var ok bool
		drafts, ok = validateVoiceAIItems(payload.Items, today)
		if !ok {
			return ErrUpstream
		}
		return nil
	})
	return drafts, err
}

type voiceAIItem struct {
	Category      string `json:"category"`
	AmountKopecks *int64 `json:"amountKopecks"`
	LitersML      *int64 `json:"litersMl"`
	OdometerKm    *int64 `json:"odometerKm"`
	FullTank      bool   `json:"fullTank"`
	Date          string `json:"date"`
	Place         string `json:"place"`
	Comment       string `json:"comment"`
}

type voiceAIPayload struct {
	Items []voiceAIItem `json:"items"`
}

func validateVoiceAIItems(items []voiceAIItem, today string) ([]domain.BatchExpenseDraft, bool) {
	drafts := make([]domain.BatchExpenseDraft, 0, len(items))
	for _, item := range items {
		category := domain.Category(strings.ToLower(strings.TrimSpace(item.Category)))
		if !category.Valid() {
			return nil, false
		}
		if item.AmountKopecks == nil || *item.AmountKopecks <= 0 || *item.AmountKopecks > maxVoiceAmountKopecks {
			return nil, false
		}
		if item.LitersML != nil && (*item.LitersML <= 0 || *item.LitersML > maxVoiceLitersML || category != domain.Fuel) {
			return nil, false
		}
		if item.OdometerKm != nil && (*item.OdometerKm <= 0 || *item.OdometerKm > maxVoiceOdometerKm) {
			return nil, false
		}
		date := strings.TrimSpace(item.Date)
		if date == "" {
			date = today
		} else if domain.ValidateDate("date", date) != nil || date > today {
			return nil, false
		}
		drafts = append(drafts, domain.BatchExpenseDraft{
			Category:      category,
			AmountKopecks: domain.Kopecks(*item.AmountKopecks),
			LitersML:      item.LitersML,
			OdometerKm:    item.OdometerKm,
			FullTank:      item.FullTank,
			Date:          date,
			Place:         capVoiceRunes(strings.TrimSpace(item.Place), maxVoicePlaceRunes),
			Comment:       capVoiceRunes(strings.TrimSpace(item.Comment), maxVoiceCommentRunes),
		})
	}
	if len(drafts) == 0 {
		return nil, false
	}
	return drafts, true
}

func capVoiceRunes(value string, limit int) string {
	if utf8.RuneCountInString(value) <= limit {
		return value
	}
	return string([]rune(value)[:limit])
}
