package domain

type AIQuotaBucket string

const (
	AIQuotaText   AIQuotaBucket = "text"
	AIQuotaStudio AIQuotaBucket = "studio"
)

type AIQuotaState struct {
	Bucket    AIQuotaBucket `json:"bucket"`
	Month     string        `json:"month"`
	Used      int           `json:"used"`
	Limit     int           `json:"limit"`
	Remaining int           `json:"remaining"`
}

type AICallStatus string

const (
	AIStatusOK       = "ok"
	AIStatusError    = "error"
	AIStatusFallback = "fallback"
)

type AICallMetric struct {
	ConfirmationUserID *UserID
	ConfirmationCarID  *CarID
	CreatedAt          string
	Feature            string
	Model              string
	ProviderHost       string
	Status             string
	LatencyMs          int64
	PromptTokens       int64
	CompletionTokens   int64
}

type AIModelMetricRow struct {
	Feature          string  `json:"feature"`
	Model            string  `json:"model"`
	Calls            int     `json:"calls"`
	OkCalls          int     `json:"okCalls"`
	ErrorCalls       int     `json:"errorCalls"`
	FallbackCalls    int     `json:"fallbackCalls"`
	AvgLatencyMs     float64 `json:"avgLatencyMs"`
	PromptTokens     int64   `json:"promptTokens"`
	CompletionTokens int64   `json:"completionTokens"`
	ConfirmedCount   int     `json:"confirmedCount"`
}
