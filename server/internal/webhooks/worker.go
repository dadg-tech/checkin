package webhooks

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"checkin/server/internal/outbound"
	"checkin/server/internal/store"
)

const (
	MaxAttempts       = 5
	baseRetryDelay    = 30 * time.Second
	maxRetryDelay     = time.Hour
	deliveryLeaseTime = 2 * time.Minute
	maxErrorLength    = 500
)

// RetryDelay returns bounded exponential backoff for the given attempt count
// (1 after the first failure). MaxAttempts failures end the delivery.
func RetryDelay(attempt int) time.Duration {
	if attempt < 1 {
		attempt = 1
	}
	delay := baseRetryDelay
	for i := 1; i < attempt; i++ {
		delay *= 2
		if delay >= maxRetryDelay {
			return maxRetryDelay
		}
	}
	return delay
}

// Worker drains the webhook_deliveries outbox and signs each POST body.
type Worker struct {
	store  *store.Store
	cipher *Cipher
	client *http.Client
	now    func() time.Time
}

func NewWorker(db *store.Store, cipher *Cipher, client *http.Client) *Worker {
	if client == nil {
		client = outbound.NewSafeClient(nil)
	}
	return &Worker{store: db, cipher: cipher, client: client, now: time.Now}
}

// Run polls the outbox until ctx is cancelled. Enqueueing is non-blocking:
// HTTP handlers only insert rows in their own transaction.
func (w *Worker) Run(ctx context.Context, interval time.Duration) {
	if interval <= 0 {
		interval = 15 * time.Second
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if _, err := w.DeliverDue(ctx, 50); err != nil && !errors.Is(err, context.Canceled) {
				slog.Warn("webhook delivery pass failed", "error", err)
			}
		}
	}
}

// DeliverDue attempts all due pending deliveries once, in order.
func (w *Worker) DeliverDue(ctx context.Context, limit int) (int, error) {
	if limit <= 0 {
		limit = 50
	}
	batchNow := w.now().UTC()
	jobs, err := w.store.DueWebhookDeliveries(ctx, store.WebhookTime(batchNow), limit)
	if err != nil {
		return 0, err
	}
	processed := 0
	for _, job := range jobs {
		if err := w.deliver(ctx, job); err != nil {
			return processed, err
		}
		processed++
	}
	return processed, nil
}

func (w *Worker) deliver(ctx context.Context, job store.WebhookDeliveryJob) error {
	// Each claim gets a fresh clock so a slow earlier request cannot start a
	// later delivery with an already-expired lease.
	now := w.now().UTC()
	nowText := store.WebhookTime(now)
	lease := store.WebhookTime(now.Add(deliveryLeaseTime))
	claimed, err := w.store.ClaimWebhookDelivery(ctx, job.ID, nowText, lease)
	if err != nil || !claimed {
		return err
	}
	attempts := job.Attempts + 1
	fail := func(statusCode *int, message string) error {
		message = truncateError(message)
		if attempts >= MaxAttempts {
			return w.store.FinishWebhookDelivery(ctx, job.ID, store.WebhookDeliveryResult{
				Status: "failed", Attempts: attempts, LeaseUntil: lease, LastStatusCode: statusCode, LastError: message,
			})
		}
		next := store.WebhookTime(now.Add(RetryDelay(attempts)))
		return w.store.FinishWebhookDelivery(ctx, job.ID, store.WebhookDeliveryResult{
			Status: "pending", Attempts: attempts, LeaseUntil: lease, NextAttemptAt: &next, LastStatusCode: statusCode, LastError: message,
		})
	}
	if w.cipher == nil {
		return fail(nil, "webhook signing key is not configured")
	}
	secret, err := w.cipher.Open(job.SecretEncrypted)
	if err != nil {
		return fail(nil, "webhook signing secret could not be decrypted")
	}
	body := []byte(job.PayloadJSON)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, job.URL, bytes.NewReader(body))
	if err != nil {
		return fail(nil, "invalid webhook request")
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "Checkin-Webhook/1")
	req.Header.Set(SignatureHeader, Sign(secret, body))
	req.Header.Set("X-Checkin-Event", job.EventType)
	req.Header.Set("X-Checkin-Delivery", strconv.FormatInt(job.ID, 10))
	resp, err := w.client.Do(req)
	if err != nil {
		return fail(nil, err.Error())
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	if resp.StatusCode >= http.StatusOK && resp.StatusCode < http.StatusMultipleChoices {
		deliveredAt := store.WebhookTime(now)
		code := resp.StatusCode
		return w.store.FinishWebhookDelivery(ctx, job.ID, store.WebhookDeliveryResult{
			Status: "delivered", Attempts: attempts, LeaseUntil: lease, LastStatusCode: &code, DeliveredAt: &deliveredAt,
		})
	}
	code := resp.StatusCode
	return fail(&code, fmt.Sprintf("unexpected status %d", code))
}

func truncateError(message string) string {
	if len(message) > maxErrorLength {
		return message[:maxErrorLength]
	}
	return message
}
