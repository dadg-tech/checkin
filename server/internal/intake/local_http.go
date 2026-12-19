package intake

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/outbound"
)

const maxLocalTranscriptionResponseBytes = 256 << 10

// LocalHTTPTranscriber sends audio to a loopback-only speech-to-text sidecar.
// Loopback is enforced so voice recordings are never sent to a remote host
// without explicit user consent.
type LocalHTTPTranscriber struct {
	endpoint string
	client   http.Client
}

func NewLocalHTTPTranscriber(rawURL string, client *http.Client) (*LocalHTTPTranscriber, error) {
	rawURL = strings.TrimSpace(rawURL)
	parsed, err := outbound.HTTPSURL(rawURL)
	if err != nil {
		return nil, errors.New("LOCAL_STT_URL must be a loopback HTTP(S) URL")
	}
	if parsed.RawQuery != "" || parsed.ForceQuery {
		return nil, errors.New("LOCAL_STT_URL must not contain query parameters")
	}
	host := strings.ToLower(parsed.Hostname())
	switch host {
	case "localhost", "127.0.0.1", "::1":
	default:
		return nil, errors.New("LOCAL_STT_URL must use a loopback host (localhost, 127.0.0.1, or ::1)")
	}
	if port := parsed.Port(); port != "" {
		parsed.Host = net.JoinHostPort(host, port)
	} else {
		parsed.Host = host
	}
	if client == nil {
		dialer := &net.Dialer{Timeout: 5 * time.Second}
		transport := &http.Transport{
			Proxy: nil,
			DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
				h, _, err := net.SplitHostPort(addr)
				if err != nil {
					return nil, err
				}
				if !strings.EqualFold(h, "localhost") {
					ip, parseErr := netip.ParseAddr(h)
					if parseErr != nil || !ip.Unmap().IsLoopback() {
						return nil, errors.New("refusing non-loopback local STT dial")
					}
				}
				return dialer.DialContext(ctx, network, addr)
			},
		}
		client = &http.Client{Timeout: 30 * time.Second, Transport: transport}
	}
	return &LocalHTTPTranscriber{
		endpoint: parsed.String(),
		client:   outbound.WithoutRedirects(*client),
	}, nil
}

func (l *LocalHTTPTranscriber) Transcribe(ctx context.Context, data []byte, contentType string) (string, error) {
	if len(data) == 0 || len(data) > domain.MaxAttachmentBytes {
		return "", errors.New("invalid audio size")
	}
	mediaType, _, err := mime.ParseMediaType(contentType)
	if err != nil {
		return "", errors.New("unsupported audio MIME type")
	}
	extension := audioExtension(mediaType)
	if extension == "" {
		return "", errors.New("unsupported audio MIME type")
	}
	if _, err := ValidateAudioContainer(data, mediaType); err != nil {
		return "", err
	}

	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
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

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, l.endpoint, &body)
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", writer.FormDataContentType())
	response, err := l.client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		return "", errors.New("transcription request failed")
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return "", fmt.Errorf("local STT returned status %d", response.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(response.Body, maxLocalTranscriptionResponseBytes+1))
	if err != nil {
		return "", errors.New("transcription response read failed")
	}
	if len(raw) > maxLocalTranscriptionResponseBytes {
		return "", errors.New("transcription response too large")
	}
	var result struct {
		Text string `json:"text"`
	}
	if err := json.Unmarshal(raw, &result); err != nil || strings.TrimSpace(result.Text) == "" {
		return "", errors.New("transcription response has no text")
	}
	return strings.TrimSpace(result.Text), nil
}
