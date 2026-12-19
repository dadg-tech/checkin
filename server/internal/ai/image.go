package ai

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/png"
	"mime/multipart"
	"net/textproto"
	"strings"
	"time"

	"checkin/server/internal/domain"
)

func (s *Service) GenerateStudioCover(ctx context.Context, scope Scope, image []byte, contentType string) ([]byte, int64, error) {
	if !s.HasStudio() {
		return nil, 0, ErrDisabled
	}
	return s.editImage(ctx, scope, image, contentType)
}

func (s *Service) editImage(ctx context.Context, scope Scope, image []byte, contentType string) ([]byte, int64, error) {
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	fields := map[string]string{
		"model": s.config.ImageModel, "prompt": studioPrompt, "background": "transparent",
		"output_format": "png", "size": "1536x1024", "quality": s.config.ImageQuality,
	}
	// The OpenAI image-edit schema has no storage parameter.
	if !strings.EqualFold(s.base.Hostname(), "api.openai.com") {
		fields["store"] = "false"
	}
	for key, value := range fields {
		if err := form.WriteField(key, value); err != nil {
			return nil, 0, ErrUpstream
		}
	}
	filename := "car.jpg"
	if contentType == "image/png" {
		filename = "car.png"
	}
	header := textproto.MIMEHeader{}
	header.Set("Content-Disposition", `form-data; name="image"; filename="`+filename+`"`)
	header.Set("Content-Type", contentType)
	part, err := form.CreatePart(header)
	if err != nil {
		return nil, 0, ErrUpstream
	}
	if _, err := part.Write(image); err != nil {
		return nil, 0, ErrUpstream
	}
	if err := form.Close(); err != nil {
		return nil, 0, ErrUpstream
	}

	var resultPNG []byte
	spec := callSpec{
		feature: "studio_cover", model: s.config.ImageModel, bucket: domain.AIQuotaStudio,
		path: "/images/edits", contentType: form.FormDataContentType(), timeout: 35 * time.Second, maxBytes: 20 << 20,
	}
	id, err := s.call(ctx, scope, spec, body.Bytes(), func(raw []byte) (tokenUsage, error) {
		var result struct {
			Data []struct {
				B64JSON string `json:"b64_json"`
			}
			Usage struct {
				InputTokens  int64 `json:"input_tokens"`
				OutputTokens int64 `json:"output_tokens"`
			}
		}
		if json.Unmarshal(raw, &result) != nil || len(result.Data) == 0 {
			return tokenUsage{}, ErrUpstream
		}
		usage := tokenUsage{PromptTokens: result.Usage.InputTokens, CompletionTokens: result.Usage.OutputTokens}
		data, err := base64.StdEncoding.DecodeString(result.Data[0].B64JSON)
		if err != nil {
			return usage, ErrUpstream
		}
		config, err := png.DecodeConfig(bytes.NewReader(data))
		if err != nil || config.Width > 4096 || config.Height > 4096 {
			return usage, ErrUpstream
		}
		decoded, err := png.Decode(bytes.NewReader(data))
		if err != nil || !hasVisiblePixels(decoded) {
			return usage, ErrUpstream
		}
		resultPNG = data
		return usage, nil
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
