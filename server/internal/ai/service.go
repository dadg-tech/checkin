package ai

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/openai/openai-go"
	"github.com/openai/openai-go/option"
	"github.com/openai/openai-go/shared"

	"checkin/server/internal/domain"
	"checkin/server/internal/outbound"
)

var (
	ErrDisabled      = errors.New("AI is disabled")
	ErrQuotaExceeded = errors.New("monthly AI quota exceeded")
	ErrRateLimited   = errors.New("AI minute rate limit exceeded")
	ErrBusy          = errors.New("AI service is busy")
	ErrPIIRejected   = errors.New("AI input contains personal identifiers")
	ErrUpstream      = errors.New("AI provider request failed")
)

type Config struct {
	BaseURL            string
	APIKey             string
	AssistantModel     string
	FastModel          string
	VisionModel        string
	ImageModel         string
	ImageQuality       string
	TextMonthlyLimit   int
	StudioMonthlyLimit int
	StructuredOutputs  *bool
	HTTPClient         *http.Client
	Now                func() time.Time
}

type QuotaStore interface {
	ReserveAIQuota(context.Context, domain.UserID, domain.CarID, domain.AIQuotaBucket, string, int, string) (bool, error)
	RefundAIQuota(context.Context, domain.UserID, domain.CarID, domain.AIQuotaBucket, string, string) error
	AIQuotaStatus(context.Context, domain.UserID, domain.CarID, domain.AIQuotaBucket, string, int) (domain.AIQuotaState, error)
}

type MetricsStore interface {
	RecordAICallMetric(context.Context, domain.AICallMetric) (int64, error)
}

type Service struct {
	config      Config
	base        *url.URL
	sdk         openai.Client
	quotas      QuotaStore
	metrics     MetricsStore
	textSlots   chan struct{}
	studioSlots chan struct{}

	structuredOutputs bool

	mu    sync.Mutex
	calls map[rateKey][]time.Time
}

type rateKey struct {
	user   domain.UserID
	bucket domain.AIQuotaBucket
}

type Scope struct {
	UserID domain.UserID
	CarID  domain.CarID
}

func NewFromEnv(getenv func(string) string, quotas QuotaStore, metrics MetricsStore) *Service {
	if getenv == nil {
		getenv = os.Getenv
	}
	textLimit, _ := strconv.Atoi(strings.TrimSpace(getenv("AI_TEXT_MONTHLY_LIMIT")))
	studioLimit, _ := strconv.Atoi(strings.TrimSpace(getenv("AI_STUDIO_MONTHLY_LIMIT")))
	var structuredOutputs *bool
	switch strings.ToLower(strings.TrimSpace(getenv("OPENAI_STRUCTURED_OUTPUTS"))) {
	case "1", "true":
		enabled := true
		structuredOutputs = &enabled
	case "0", "false":
		enabled := false
		structuredOutputs = &enabled
	}
	return New(Config{
		BaseURL: getenv("OPENAI_BASE_URL"), APIKey: getenv("OPENAI_API_KEY"),
		AssistantModel: getenv("OPENAI_ASSISTANT_MODEL"), FastModel: getenv("OPENAI_FAST_MODEL"),
		VisionModel: getenv("OPENAI_STUDIO_VISION_MODEL"),
		ImageModel:  getenv("OPENAI_IMAGE_MODEL"), ImageQuality: getenv("OPENAI_IMAGE_QUALITY"),
		TextMonthlyLimit: textLimit, StudioMonthlyLimit: studioLimit,
		StructuredOutputs: structuredOutputs,
	}, quotas, metrics)
}

func New(config Config, quotas QuotaStore, metrics MetricsStore) *Service {
	base, _ := outbound.OpenAIBaseURL(config.BaseURL)
	config.APIKey = strings.TrimSpace(config.APIKey)
	if base != nil && strings.EqualFold(base.Hostname(), "api.openai.com") && config.APIKey == "" {
		base = nil
	}
	config.AssistantModel = strings.TrimSpace(config.AssistantModel)
	config.FastModel = strings.TrimSpace(config.FastModel)
	if config.FastModel == "" {
		config.FastModel = config.AssistantModel
	}
	config.VisionModel = strings.TrimSpace(config.VisionModel)
	config.ImageModel = strings.TrimSpace(config.ImageModel)
	config.ImageQuality = strings.TrimSpace(config.ImageQuality)
	if config.ImageModel == "" {
		config.ImageModel = "gpt-image-1"
	}
	if config.ImageQuality == "" {
		config.ImageQuality = "medium"
	}
	if config.TextMonthlyLimit <= 0 {
		config.TextMonthlyLimit = 80
	}
	if config.StudioMonthlyLimit <= 0 {
		config.StudioMonthlyLimit = 3
	}
	if config.Now == nil {
		config.Now = time.Now
	}
	client := http.Client{}
	if config.HTTPClient != nil {
		client = *config.HTTPClient
	}
	safeClient := outbound.WithoutRedirects(client)
	structuredOutputs := base != nil && strings.EqualFold(base.Hostname(), "api.openai.com")
	if config.StructuredOutputs != nil {
		structuredOutputs = *config.StructuredOutputs
	}
	service := &Service{
		config: config, base: base,
		quotas: quotas, metrics: metrics, textSlots: make(chan struct{}, 4),
		studioSlots: make(chan struct{}, 2), calls: make(map[rateKey][]time.Time),
		structuredOutputs: structuredOutputs,
	}
	if base != nil {
		transport := safeClient.Transport
		if transport == nil {
			transport = http.DefaultTransport
		}
		safeClient.Transport = &maxBytesRoundTripper{next: transport}
		opts := []option.RequestOption{
			option.WithBaseURL(base.String()),
			option.WithHTTPClient(&safeClient),
			option.WithMaxRetries(0),
			option.WithMiddleware(rejectNonSuccessStatus),
			option.WithHeaderDel("OpenAI-Organization"),
			option.WithHeaderDel("OpenAI-Project"),
		}
		if config.APIKey != "" {
			opts = append(opts, option.WithAPIKey(config.APIKey))
		} else {
			opts = append(opts, option.WithHeaderDel("authorization"))
		}
		service.sdk = openai.NewClient(opts...)
	}
	return service
}

type maxBytesContextKey struct{}

type responseBodyLimitError struct{ statusCode int }

func (e *responseBodyLimitError) Error() string { return "AI response body exceeds size limit" }

type unexpectedStatusError struct{ statusCode int }

func (e *unexpectedStatusError) Error() string { return "unexpected AI provider status" }

func statusRefund(statusCode int) bool {
	return statusCode >= http.StatusInternalServerError ||
		statusCode == http.StatusRequestTimeout ||
		statusCode == http.StatusTooManyRequests
}

func rejectNonSuccessStatus(req *http.Request, next option.MiddlewareNext) (*http.Response, error) {
	resp, err := next(req)
	if err != nil {
		return resp, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		resp.Body.Close()
		return resp, &unexpectedStatusError{statusCode: resp.StatusCode}
	}
	return resp, nil
}

type maxBytesRoundTripper struct{ next http.RoundTripper }

func (rt *maxBytesRoundTripper) RoundTrip(req *http.Request) (*http.Response, error) {
	resp, err := rt.next.RoundTrip(req)
	if err != nil {
		return resp, err
	}
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		ct := strings.TrimSpace(resp.Header.Get("Content-Type"))
		if ct == "" || strings.HasPrefix(strings.ToLower(ct), "text/plain") {
			resp.Header.Set("Content-Type", "application/json")
		}
	}
	maxBytes, ok := req.Context().Value(maxBytesContextKey{}).(int64)
	if !ok || maxBytes <= 0 {
		return resp, nil
	}
	resp.Body = &maxBytesBody{ReadCloser: resp.Body, maxBytes: maxBytes, statusCode: resp.StatusCode}
	return resp, nil
}

type maxBytesBody struct {
	io.ReadCloser
	maxBytes   int64
	read       int64
	statusCode int
}

func (b *maxBytesBody) Read(p []byte) (int, error) {
	if b.read > b.maxBytes {
		return 0, &responseBodyLimitError{statusCode: b.statusCode}
	}
	remaining := b.maxBytes + 1 - b.read
	if int64(len(p)) > remaining {
		p = p[:remaining]
	}
	n, err := b.ReadCloser.Read(p)
	b.read += int64(n)
	if b.read > b.maxBytes {
		return n, &responseBodyLimitError{statusCode: b.statusCode}
	}
	return n, err
}

func classifySDKError(err error) (bool, error) {
	if err == nil {
		return false, nil
	}
	var apiErr *openai.Error
	if errors.As(err, &apiErr) {
		return statusRefund(apiErr.StatusCode), ErrUpstream
	}
	var statusErr *unexpectedStatusError
	if errors.As(err, &statusErr) {
		return statusRefund(statusErr.statusCode), ErrUpstream
	}
	var limitErr *responseBodyLimitError
	if errors.As(err, &limitErr) {
		if limitErr.statusCode >= 400 {
			return statusRefund(limitErr.statusCode), ErrUpstream
		}
		return true, ErrUpstream
	}
	return true, ErrUpstream
}

func (s *Service) enabled() bool {
	return s != nil && s.base != nil && s.quotas != nil && s.metrics != nil
}

func (s *Service) HasAssistant() bool { return s.enabled() && s.config.AssistantModel != "" }
func (s *Service) HasVision() bool    { return s.enabled() && s.config.VisionModel != "" }
func (s *Service) HasStudio() bool    { return s.enabled() }

func (s *Service) AssistantHost() string {
	if !s.HasAssistant() && !s.HasVision() {
		return ""
	}
	return s.base.Host
}

type ImageConfig struct {
	Host    string
	Model   string
	Quality string
}

func (s *Service) ImageConfig() ImageConfig {
	if !s.HasStudio() {
		return ImageConfig{}
	}
	return ImageConfig{Host: s.base.Host, Model: s.config.ImageModel, Quality: s.config.ImageQuality}
}

func (s *Service) limit(bucket domain.AIQuotaBucket) int {
	if bucket == domain.AIQuotaStudio {
		return s.config.StudioMonthlyLimit
	}
	return s.config.TextMonthlyLimit
}

func quotaMonth(now time.Time) string {
	return now.In(domain.MoscowLocation).Format("2006-01")
}

func (s *Service) QuotaStatus(ctx context.Context, scope Scope, bucket domain.AIQuotaBucket) (domain.AIQuotaState, error) {
	if s == nil || s.quotas == nil {
		return domain.AIQuotaState{}, ErrDisabled
	}
	month := quotaMonth(s.config.Now())
	return s.quotas.AIQuotaStatus(ctx, scope.UserID, scope.CarID, bucket, month, s.limit(bucket))
}

func (s *Service) allow(user domain.UserID, bucket domain.AIQuotaBucket, now time.Time) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	cutoff := now.Add(-time.Minute)
	for key, times := range s.calls {
		for len(times) > 0 && !times[0].After(cutoff) {
			times = times[1:]
		}
		if len(times) == 0 {
			delete(s.calls, key)
		} else {
			s.calls[key] = times
		}
	}
	key := rateKey{user, bucket}
	limit := 6
	if bucket == domain.AIQuotaStudio {
		limit = 4
	}
	if len(s.calls[key]) >= limit {
		return false
	}
	s.calls[key] = append(s.calls[key], now)
	return true
}

type tokenUsage struct {
	PromptTokens     int64 `json:"prompt_tokens"`
	CompletionTokens int64 `json:"completion_tokens"`
}

type callSpec struct {
	feature, model string
	bucket         domain.AIQuotaBucket
	timeout        time.Duration
	maxBytes       int64
	fallback       bool
	prepaid        bool
	schema         *shared.ResponseFormatJSONSchemaJSONSchemaParam
}

func (s *Service) call(ctx context.Context, scope Scope, spec callSpec, run func(context.Context) (tokenUsage, bool, error)) (int64, error) {
	slots := s.textSlots
	if spec.bucket == domain.AIQuotaStudio {
		slots = s.studioSlots
	}
	select {
	case slots <- struct{}{}:
		defer func() { <-slots }()
	case <-ctx.Done():
		return 0, ErrUpstream
	default:
		return 0, ErrBusy
	}
	now := s.config.Now().UTC()
	if !s.allow(scope.UserID, spec.bucket, now) {
		return 0, ErrRateLimited
	}
	reqCtx, cancel := context.WithTimeout(ctx, spec.timeout)
	defer cancel()
	if spec.maxBytes > 0 {
		reqCtx = context.WithValue(reqCtx, maxBytesContextKey{}, spec.maxBytes)
	}

	month, timestamp := quotaMonth(now), now.Format(time.RFC3339Nano)
	if !spec.prepaid {
		reserved, err := s.quotas.ReserveAIQuota(ctx, scope.UserID, scope.CarID, spec.bucket, month, s.limit(spec.bucket), timestamp)
		if err != nil {
			slog.Warn("AI quota reservation failed", "feature", spec.feature)
			return 0, ErrUpstream
		}
		if !reserved {
			return 0, ErrQuotaExceeded
		}
	}
	start := time.Now()
	usage, refund, callErr := run(reqCtx)
	metric := domain.AICallMetric{
		CreatedAt: timestamp, Feature: spec.feature, Model: spec.model, ProviderHost: s.base.Hostname(),
		Status: domain.AIStatusOK, LatencyMs: time.Since(start).Milliseconds(),
		PromptTokens: max(0, usage.PromptTokens), CompletionTokens: max(0, usage.CompletionTokens),
	}
	if callErr != nil {
		metric.Status = domain.AIStatusError
		if spec.fallback {
			metric.Status = domain.AIStatusFallback
		}
	}

	// The spent reservation and attempt record outlive request cancellation.
	if refund && !spec.prepaid {
		finalCtx, done := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
		err := s.quotas.RefundAIQuota(finalCtx, scope.UserID, scope.CarID, spec.bucket, month, s.config.Now().UTC().Format(time.RFC3339Nano))
		done()
		if err != nil {
			slog.Warn("AI quota refund failed", "feature", spec.feature)
		}
	}
	if callErr == nil && (spec.feature == "estimate_parse" || spec.feature == "estimate_vision") {
		metric.ConfirmationUserID, metric.ConfirmationCarID = &scope.UserID, &scope.CarID
	}
	finalCtx, done := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
	defer done()
	id, err := s.metrics.RecordAICallMetric(finalCtx, metric)
	if err != nil {
		slog.Warn("AI call metric write failed", "feature", spec.feature)
	}
	return id, callErr
}

// Confirm records that the user applied a previously successful result.
func (s *Service) Confirm(ctx context.Context, id int64, scopes ...Scope) {
	if id <= 0 {
		return
	}
	finalCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
	defer cancel()
	if len(scopes) > 0 {
		store, ok := s.metrics.(interface {
			ConfirmEstimateAICallMetric(context.Context, int64, domain.UserID, domain.CarID) error
		})
		if ok && store.ConfirmEstimateAICallMetric(finalCtx, id, scopes[0].UserID, scopes[0].CarID) != nil {
			slog.Warn("AI estimate confirmation failed")
		}
		return
	}
	store, ok := s.metrics.(interface {
		ConfirmAICallMetric(context.Context, int64) error
	})
	if !ok {
		return
	}
	if err := store.ConfirmAICallMetric(finalCtx, id); err != nil {
		slog.Warn("AI call confirmation failed")
	}
}

func (s *Service) RecordExternalMetric(ctx context.Context, feature, model, providerHost string, status domain.AICallStatus, latencyMs int64) {
	if s == nil || s.metrics == nil {
		return
	}
	finalCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
	defer cancel()
	_, err := s.metrics.RecordAICallMetric(finalCtx, domain.AICallMetric{
		CreatedAt: s.config.Now().UTC().Format(time.RFC3339Nano),
		Feature:   feature, Model: model, ProviderHost: providerHost, Status: string(status), LatencyMs: latencyMs,
	})
	if err != nil {
		slog.Warn("AI call metric write failed", "feature", feature)
	}
}
