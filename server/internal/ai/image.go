package ai

import (
	"bytes"
	"context"
	"encoding/base64"
	"image"
	"image/png"
	"strings"
	"time"

	"github.com/openai/openai-go"

	"checkin/server/internal/domain"
)

func (s *Service) GenerateStudioCover(ctx context.Context, scope Scope, image []byte, contentType string) ([]byte, int64, error) {
	if !s.HasStudio() {
		return nil, 0, ErrDisabled
	}
	return s.editImage(ctx, scope, image, contentType)
}

func (s *Service) editImage(ctx context.Context, scope Scope, imageData []byte, contentType string) ([]byte, int64, error) {
	filename := "car.jpg"
	if contentType == "image/png" {
		filename = "car.png"
	}
	params := openai.ImageEditParams{
		Image: openai.ImageEditParamsImageUnion{
			OfFile: openai.File(bytes.NewReader(imageData), filename, contentType),
		},
		Model:        openai.ImageModel(s.config.ImageModel),
		Prompt:       studioPrompt,
		Background:   openai.ImageEditParamsBackgroundTransparent,
		OutputFormat: openai.ImageEditParamsOutputFormatPNG,
		Size:         openai.ImageEditParamsSize1536x1024,
		Quality:      openai.ImageEditParamsQuality(s.config.ImageQuality),
	}
	// The OpenAI image-edit schema has no storage parameter.
	if !strings.EqualFold(s.base.Hostname(), "api.openai.com") {
		params.SetExtraFields(map[string]any{"store": "false"})
	}

	var resultPNG []byte
	spec := callSpec{
		feature: "studio_cover", model: s.config.ImageModel, bucket: domain.AIQuotaStudio,
		timeout: 35 * time.Second, maxBytes: 20 << 20,
	}
	id, err := s.call(ctx, scope, spec, func(reqCtx context.Context) (tokenUsage, bool, error) {
		resp, err := s.sdk.Images.Edit(reqCtx, params)
		if err != nil {
			refund, mapped := classifySDKError(err)
			return tokenUsage{}, refund, mapped
		}
		if len(resp.Data) == 0 {
			return tokenUsage{}, true, ErrUpstream
		}
		usage := tokenUsage{PromptTokens: resp.Usage.InputTokens, CompletionTokens: resp.Usage.OutputTokens}
		data, err := base64.StdEncoding.DecodeString(resp.Data[0].B64JSON)
		if err != nil {
			return usage, true, ErrUpstream
		}
		config, err := png.DecodeConfig(bytes.NewReader(data))
		if err != nil || config.Width > 4096 || config.Height > 4096 {
			return usage, true, ErrUpstream
		}
		decoded, err := png.Decode(bytes.NewReader(data))
		if err != nil || !hasVisiblePixels(decoded) {
			return usage, true, ErrUpstream
		}
		resultPNG = data
		return usage, false, nil
	})
	return resultPNG, id, err
}

func hasVisiblePixels(img image.Image) bool {
	bounds := img.Bounds()
	for y := bounds.Min.Y; y < bounds.Max.Y; y++ {
		for x := bounds.Min.X; x < bounds.Max.X; x++ {
			if _, _, _, alpha := img.At(x, y).RGBA(); alpha >= 16<<8 {
				return true
			}
		}
	}
	return false
}
