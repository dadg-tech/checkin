package ai

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"strings"
	"time"

	"checkin/server/internal/domain"
)

type message struct {
	Role    string `json:"role"`
	Content any    `json:"content"`
}

func (s *Service) chatText(ctx context.Context, scope Scope, spec callSpec, system string, user any, maxTokens int, structured bool, accept func(string) error) (int64, error) {
	payload := map[string]any{
		"model": spec.model, "store": false, "max_completion_tokens": maxTokens,
		"messages": []message{{Role: "system", Content: system}, {Role: "user", Content: user}},
	}
	if structured {
		payload["response_format"] = map[string]string{"type": "json_object"}
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return 0, ErrUpstream
	}
	spec.path, spec.contentType, spec.maxBytes = "/chat/completions", "application/json", 64<<10
	return s.call(ctx, scope, spec, body, func(raw []byte) (tokenUsage, error) {
		var result struct {
			Choices []struct {
				Message struct{ Content string }
			}
			Usage tokenUsage
		}
		if json.Unmarshal(raw, &result) != nil || len(result.Choices) == 0 {
			return result.Usage, ErrUpstream
		}
		content := strings.TrimSpace(result.Choices[0].Message.Content)
		if content == "" {
			return result.Usage, ErrUpstream
		}
		return result.Usage, accept(content)
	})
}

func (s *Service) chatJSON(ctx context.Context, scope Scope, spec callSpec, system string, user any, maxTokens int, accept func([]byte) error) (int64, error) {
	return s.chatJSONWithMetric(ctx, scope, spec, system, user, maxTokens, accept)
}

func (s *Service) chatJSONWithMetric(ctx context.Context, scope Scope, spec callSpec, system string, user any, maxTokens int, accept func([]byte) error) (int64, error) {
	return s.chatText(ctx, scope, spec, system, user, maxTokens, true, func(content string) error {
		// Some OpenAI-compatible models wrap the JSON object in a Markdown fence.
		if strings.HasPrefix(content, "```json") && strings.HasSuffix(content, "```") {
			content = strings.TrimSpace(strings.TrimSuffix(strings.TrimPrefix(content, "```json"), "```"))
		}
		return accept([]byte(content))
	})
}

func decodeDocumentJSON(raw []byte, result any) error {
	if !json.Valid(raw) {
		return ErrUpstream
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	return decoder.Decode(result)
}

func visionParts(text, contentType string, data []byte) []map[string]any {
	return []map[string]any{
		{"type": "text", "text": text},
		{"type": "image_url", "image_url": map[string]string{
			"url": "data:" + contentType + ";base64," + base64.StdEncoding.EncodeToString(data), "detail": "high",
		}},
	}
}

func (s *Service) visionJSON(ctx context.Context, scope Scope, spec callSpec, system string, png []byte, accept func([]byte) error) error {
	parts := visionParts("Найди центры передних фар по координатной сетке.", "image/png", png)
	_, err := s.chatJSON(ctx, scope, spec, system, parts, 220, accept)
	return err
}

func (s *Service) DetectStudioLights(ctx context.Context, scope Scope, png []byte) ([]domain.StudioLight, error) {
	if !s.HasStudio() {
		return nil, ErrDisabled
	}
	model := s.config.VisionModel
	if model == "" {
		model = s.config.AssistantModel
	}
	if model == "" {
		model = "gpt-4.1-mini"
	}
	spec := callSpec{
		feature: "studio_lights", model: model, bucket: domain.AIQuotaText,
		timeout: 15 * time.Second, fallback: true,
	}
	var lights []domain.StudioLight
	err := s.visionJSON(ctx, scope, spec, lightsPrompt, png, func(raw []byte) error {
		var result struct {
			Lights []domain.StudioLight `json:"lights"`
		}
		if json.Unmarshal(raw, &result) != nil || result.Lights == nil {
			return ErrUpstream
		}
		lights = result.Lights
		return nil
	})
	return lights, err
}
