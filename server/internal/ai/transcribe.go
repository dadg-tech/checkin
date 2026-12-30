package ai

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
	"net/netip"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/outbound"
)

type TranscribeConfig struct {
	BaseURL         string
	APIKey          string
	TranscribeModel string
	HTTPClient      *http.Client // Test-only override; production callers must leave nil to use the SSRF-safe dialer and 90s timeout.
}

type AudioTranscriber struct {
	baseURL         string
	apiKey          string
	transcribeModel string
	host            string
	providerHost    string
	consentKey      string
	client          http.Client
}

func NewAudioTranscriber(config TranscribeConfig) (*AudioTranscriber, error) {
	base, err := outbound.OpenAIBaseURL(config.BaseURL)
	if err != nil {
		return nil, err
	}
	client := config.HTTPClient
	if _, err := outbound.ValidatePublicHTTPSURL(base.String()); err != nil {
		ip, _ := netip.ParseAddr(base.Hostname())
		// A caller-supplied client can connect to a TLS test server on loopback.
		if client == nil || !errors.Is(err, outbound.ErrBlockedAddress) || !ip.Unmap().IsLoopback() {
			return nil, err
		}
	}
	if client == nil {
		client = outbound.NewSafeClient(nil)
		client.Timeout = 90 * time.Second
	}
	sum := sha256.Sum256([]byte(base.String() + "|" + config.TranscribeModel))
	return &AudioTranscriber{
		baseURL: base.String(), host: base.Host, providerHost: base.Hostname(), consentKey: hex.EncodeToString(sum[:10]),
		apiKey: config.APIKey, transcribeModel: config.TranscribeModel,
		client: outbound.WithoutRedirects(*client),
	}, nil
}

func (o *AudioTranscriber) Configured() bool {
	return o != nil && o.transcribeModel != ""
}

func (o *AudioTranscriber) VoiceDisclosure() (host, consentKey string) {
	if o == nil {
		return "", ""
	}
	return o.host, o.consentKey
}

func (o *AudioTranscriber) TranscribeExternal(ctx context.Context, data []byte, contentType string, record func(context.Context, string, string, string, domain.AICallStatus, int64)) (_ string, callErr error) {
	if !o.Configured() {
		return "", errors.New("voice transcription is not configured")
	}
	if len(data) == 0 || len(data) > domain.MaxAttachmentBytes {
		return "", errors.New("invalid audio size")
	}
	mediaType, _, err := mime.ParseMediaType(contentType)
	extension := outbound.AudioExtension(mediaType)
	if err != nil || extension == "" {
		return "", errors.New("unsupported audio MIME type")
	}
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	_ = writer.WriteField("model", o.transcribeModel)
	part, err := outbound.CreateAudioPart(writer, "voice"+extension, mediaType)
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
	if o.apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+o.apiKey)
	}
	if record != nil {
		start := time.Now()
		defer func() {
			status := domain.AICallStatus(domain.AIStatusOK)
			if callErr != nil {
				status = domain.AIStatusError
			}
			record(ctx, "voice_transcribe", o.transcribeModel, o.providerHost, status, time.Since(start).Milliseconds())
		}()
	}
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

func readOpenAIResponse(response *http.Response) ([]byte, error) {
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, fmt.Errorf("AI service returned status %d", response.StatusCode)
	}
	return io.ReadAll(io.LimitReader(response.Body, 2<<20))
}
