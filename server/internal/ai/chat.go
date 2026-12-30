package ai

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"strings"
	"time"

	"github.com/openai/openai-go"
	"github.com/openai/openai-go/shared"

	"checkin/server/internal/domain"
)

func (s *Service) chatText(ctx context.Context, scope Scope, spec callSpec, system string, user any, maxTokens int, structured bool, accept func(string) error) (int64, error) {
	messages := []openai.ChatCompletionMessageParamUnion{openai.SystemMessage(system)}
	switch content := user.(type) {
	case string:
		messages = append(messages, openai.UserMessage(content))
	case []openai.ChatCompletionContentPartUnionParam:
		messages = append(messages, openai.UserMessage(content))
	default:
		return 0, ErrUpstream
	}
	params := openai.ChatCompletionNewParams{
		Model:               openai.ChatModel(spec.model),
		MaxCompletionTokens: openai.Int(int64(maxTokens)),
		Store:               openai.Bool(false),
		Messages:            messages,
	}
	if structured {
		if s.structuredOutputs && spec.schema != nil {
			params.ResponseFormat = openai.ChatCompletionNewParamsResponseFormatUnion{
				OfJSONSchema: &shared.ResponseFormatJSONSchemaParam{JSONSchema: *spec.schema},
			}
		} else {
			format := shared.NewResponseFormatJSONObjectParam()
			params.ResponseFormat = openai.ChatCompletionNewParamsResponseFormatUnion{OfJSONObject: &format}
		}
	}
	spec.maxBytes = 64 << 10
	return s.call(ctx, scope, spec, func(reqCtx context.Context) (tokenUsage, bool, error) {
		resp, err := s.sdk.Chat.Completions.New(reqCtx, params)
		if err != nil {
			refund, mapped := classifySDKError(err)
			return tokenUsage{}, refund, mapped
		}
		if len(resp.Choices) == 0 {
			return tokenUsage{}, true, ErrUpstream
		}
		usage := tokenUsage{PromptTokens: resp.Usage.PromptTokens, CompletionTokens: resp.Usage.CompletionTokens}
		content := strings.TrimSpace(resp.Choices[0].Message.Content)
		if content == "" {
			return usage, true, ErrUpstream
		}
		if accept != nil && accept(content) != nil {
			return usage, true, ErrUpstream
		}
		return usage, false, nil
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

func visionParts(text, contentType string, data []byte) []openai.ChatCompletionContentPartUnionParam {
	return []openai.ChatCompletionContentPartUnionParam{
		openai.TextContentPart(text),
		openai.ImageContentPart(openai.ChatCompletionContentPartImageImageURLParam{
			URL:    "data:" + contentType + ";base64," + base64.StdEncoding.EncodeToString(data),
			Detail: "high",
		}),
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
