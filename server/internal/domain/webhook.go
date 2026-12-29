package domain

import "encoding/json"

const (
	WebhookEventExpenseCreated        = "expense.created"
	WebhookEventExpenseUpdated        = "expense.updated"
	WebhookEventExpenseDeleted        = "expense.deleted"
	WebhookEventServiceCompleted      = "service.completed"
	WebhookEventOdometerUpdated       = "odometer.updated"
	WebhookEventFuelCheckoutCompleted = "fuel_checkout.completed"
	WebhookEventFuelCheckoutPartial   = "fuel_checkout.partial"
	WebhookEventFuelCheckoutCancelled = "fuel_checkout.cancelled"
	WebhookEventFuelCheckoutFailed    = "fuel_checkout.failed"
)

var WebhookEvents = []string{
	WebhookEventExpenseCreated,
	WebhookEventExpenseUpdated,
	WebhookEventExpenseDeleted,
	WebhookEventServiceCompleted,
	WebhookEventOdometerUpdated,
	WebhookEventFuelCheckoutCompleted,
	WebhookEventFuelCheckoutPartial,
	WebhookEventFuelCheckoutCancelled,
	WebhookEventFuelCheckoutFailed,
}

func ValidWebhookEvent(event string) bool {
	for _, candidate := range WebhookEvents {
		if candidate == event {
			return true
		}
	}
	return false
}

// Webhook is an owner-configured HTTPS endpoint. The secret is never part of
// this model; only its encrypted form is stored and the plaintext is returned once.
type Webhook struct {
	ID        int64    `json:"id"`
	CarID     *int64   `json:"carId,omitempty"`
	URL       string   `json:"url"`
	Events    []string `json:"events"`
	Enabled   bool     `json:"enabled"`
	CreatedAt string   `json:"createdAt"`
	UpdatedAt string   `json:"updatedAt"`
}

type WebhookDelivery struct {
	ID             int64           `json:"id"`
	WebhookID      int64           `json:"webhookId"`
	EventType      string          `json:"eventType"`
	Payload        json.RawMessage `json:"payload"`
	Status         string          `json:"status"`
	Attempts       int             `json:"attempts"`
	NextAttemptAt  *string         `json:"nextAttemptAt,omitempty"`
	LastStatusCode *int            `json:"lastStatusCode,omitempty"`
	LastError      string          `json:"lastError,omitempty"`
	CreatedAt      string          `json:"createdAt"`
	DeliveredAt    *string         `json:"deliveredAt,omitempty"`
}
