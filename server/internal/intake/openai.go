package intake

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/outbound"
)

type OpenAIConfig struct {
	BaseURL         string
	APIKey          string
	TranscribeModel string
	HTTPClient      *http.Client
}

type OpenAI struct {
	baseURL         string
	apiKey          string
	transcribeModel string
	host            string
	providerHost    string
	consentKey      string
	client          http.Client
}

func NewOpenAI(config OpenAIConfig) (*OpenAI, error) {
	base, err := outbound.OpenAIBaseURL(config.BaseURL)
	if err != nil {
		return nil, err
	}
	client := config.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 90 * time.Second}
	}
	sum := sha256.Sum256([]byte(base.String() + "|" + config.TranscribeModel))
	return &OpenAI{
		baseURL: base.String(), host: base.Host, providerHost: base.Hostname(), consentKey: hex.EncodeToString(sum[:10]),
		apiKey: config.APIKey, transcribeModel: config.TranscribeModel,
		client: outbound.WithoutRedirects(*client),
	}, nil
}

func (o *OpenAI) transcribe(ctx context.Context, data []byte, contentType string, record []ExternalMetricRecorder) (_ string, callErr error) {
	if o.transcribeModel == "" {
		return "", ErrNoTranscriber
	}
	if len(data) == 0 || len(data) > domain.MaxAttachmentBytes {
		return "", errors.New("invalid audio size")
	}
	mediaType, _, err := mime.ParseMediaType(contentType)
	extension := audioExtension(mediaType)
	if err != nil || extension == "" {
		return "", errors.New("unsupported audio MIME type")
	}
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	_ = writer.WriteField("model", o.transcribeModel)
	_ = writer.WriteField("language", "ru")
	part, err := writer.CreatePart(textPartHeaders("file", "voice"+extension, mediaType))
	if err != nil {
		return "", err
	}
	if _, err := part.Write(data); err != nil {
		return "", err
	}
	if err := writer.Close(); err != nil {
		return "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, o.baseURL+"/audio/transcriptions", &body)
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", writer.FormDataContentType())
	o.authorize(req)
	start := time.Now()
	defer func() {
		latency := time.Since(start).Milliseconds()
		status := domain.AICallStatus(domain.AIStatusOK)
		if callErr != nil {
			status = domain.AIStatusError
		}
		for _, write := range record {
			if write != nil {
				write(ctx, "voice_transcribe", o.transcribeModel, o.providerHost, status, latency)
			}
		}
	}()
	response, err := o.client.Do(req)
	if err != nil {
		return "", errors.New("transcription request failed")
	}
	defer response.Body.Close()
	raw, err := readOpenAIResponse(response)
	if err != nil {
		return "", err
	}
	var result struct {
		Text string `json:"text"`
	}
	if err := json.Unmarshal(raw, &result); err != nil || strings.TrimSpace(result.Text) == "" {
		return "", errors.New("transcription response has no text")
	}
	return strings.TrimSpace(result.Text), nil
}

func (o *OpenAI) authorize(req *http.Request) {
	if o.apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+o.apiKey)
	}
}

func readOpenAIResponse(response *http.Response) ([]byte, error) {
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, fmt.Errorf("AI service returned status %d", response.StatusCode)
	}
	return io.ReadAll(io.LimitReader(response.Body, 2<<20))
}

func audioExtension(contentType string) string {
	switch contentType {
	case "audio/mpeg":
		return ".mp3"
	case "audio/wav", "audio/x-wav":
		return ".wav"
	case "audio/flac", "audio/x-flac":
		return ".flac"
	case "audio/mp4", "audio/m4a", "audio/x-m4a":
		return ".m4a"
	case "audio/webm":
		return ".webm"
	case "audio/ogg", "application/ogg":
		return ".ogg"
	default:
		return ""
	}
}

func textPartHeaders(field, filename, contentType string) textproto.MIMEHeader {
	return textproto.MIMEHeader{
		"Content-Disposition": []string{fmt.Sprintf(`form-data; name=%q; filename=%q`, field, filename)},
		"Content-Type":        []string{contentType},
	}
}
