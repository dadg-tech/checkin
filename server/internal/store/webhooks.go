package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"checkin/server/internal/domain"
)

const webhookTimeLayout = "2006-01-02T15:04:05.000000000Z"

// WebhookTime formats timestamps so text comparison orders pending deliveries
// chronologically on both SQLite and PostgreSQL.
func WebhookTime(t time.Time) string {
	return t.UTC().Format(webhookTimeLayout)
}

type WebhookInput struct {
	CarID   *int64
	URL     string
	Events  []string
	Enabled *bool
}

type WebhookPatch struct {
	URL     *string
	Events  *[]string
	Enabled *bool
}

type WebhookDeliveryJob struct {
	ID              int64
	WebhookID       int64
	EventType       string
	PayloadJSON     string
	Attempts        int
	NextAttemptAt   string
	URL             string
	SecretEncrypted string
}

type WebhookDeliveryResult struct {
	Status         string
	Attempts       int
	LeaseUntil     string
	NextAttemptAt  *string
	LastStatusCode *int
	LastError      string
	DeliveredAt    *string
}

func normalizeWebhookURL(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > 2048 || !strings.HasPrefix(strings.ToLower(raw), "https://") {
		return "", &domain.ValidationError{Field: "url", Message: "Укажите HTTPS-адрес для уведомлений."}
	}
	return raw, nil
}

func normalizeWebhookEvents(events []string) ([]string, error) {
	if len(events) == 0 || len(events) > len(domain.WebhookEvents) {
		return nil, &domain.ValidationError{Field: "events", Message: "Выберите хотя бы одно событие вебхука."}
	}
	seen := map[string]bool{}
	out := make([]string, 0, len(events))
	for _, event := range events {
		event = strings.TrimSpace(event)
		if !domain.ValidWebhookEvent(event) {
			return nil, &domain.ValidationError{Field: "events", Message: "Указано неизвестное событие вебхука."}
		}
		if !seen[event] {
			seen[event] = true
			out = append(out, event)
		}
	}
	slices.Sort(out)
	return out, nil
}

func decodeWebhookEvents(raw string) ([]string, error) {
	var events []string
	if err := json.Unmarshal([]byte(raw), &events); err != nil {
		return nil, err
	}
	if events == nil {
		events = []string{}
	}
	return events, nil
}

func decodeWebhookEnabled(raw int) bool { return raw != 0 }

func (s *WebhookRepo) ownedCar(ctx context.Context, tx *sql.Tx, userID domain.UserID, carID int64) error {
	var allowed bool
	err := tx.QueryRowContext(ctx, `SELECT EXISTS (
		SELECT 1 FROM cars WHERE id = ? AND user_id = ? AND archived_at IS NULL
	)`, carID, userID).Scan(&allowed)
	if err != nil {
		return err
	}
	if !allowed {
		return &domain.ValidationError{Field: "carId", Message: "Выберите активную машину."}
	}
	return nil
}

func (s *WebhookRepo) CreateWebhook(ctx context.Context, userID domain.UserID, input WebhookInput, encryptedSecret string) (domain.Webhook, error) {
	url, err := normalizeWebhookURL(input.URL)
	if err != nil {
		return domain.Webhook{}, err
	}
	events, err := normalizeWebhookEvents(input.Events)
	if err != nil {
		return domain.Webhook{}, err
	}
	if strings.TrimSpace(encryptedSecret) == "" {
		return domain.Webhook{}, errors.New("webhooks: encrypted secret is empty")
	}
	enabled := true
	if input.Enabled != nil {
		enabled = *input.Enabled
	}
	eventsJSON, err := json.Marshal(events)
	if err != nil {
		return domain.Webhook{}, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.Webhook{}, err
	}
	defer tx.Rollback()
	if input.CarID != nil {
		if err := s.ownedCar(ctx, tx, userID, *input.CarID); err != nil {
			return domain.Webhook{}, err
		}
	}
	now := domain.Timestamp()
	var id int64
	err = tx.QueryRowContext(ctx, `
		INSERT INTO user_webhooks (user_id, car_id, url, secret_encrypted, events_json, enabled, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
		userID, input.CarID, url, encryptedSecret, string(eventsJSON), flagInt(enabled), now, now).Scan(&id)
	if err != nil {
		return domain.Webhook{}, err
	}
	if err = tx.Commit(); err != nil {
		return domain.Webhook{}, err
	}
	return domain.Webhook{ID: id, CarID: input.CarID, URL: url, Events: events, Enabled: enabled, CreatedAt: now, UpdatedAt: now}, nil
}

func scanWebhook(row scanner) (domain.Webhook, error) {
	var w domain.Webhook
	var carID sql.NullInt64
	var eventsJSON string
	var enabled int
	if err := row.Scan(&w.ID, &carID, &w.URL, &eventsJSON, &enabled, &w.CreatedAt, &w.UpdatedAt); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return w, ErrNotFound
		}
		return w, err
	}
	if carID.Valid {
		value := carID.Int64
		w.CarID = &value
	}
	events, err := decodeWebhookEvents(eventsJSON)
	if err != nil {
		return w, err
	}
	w.Events = events
	w.Enabled = decodeWebhookEnabled(enabled)
	return w, nil
}

func (s *WebhookRepo) Webhooks(ctx context.Context, userID domain.UserID) ([]domain.Webhook, error) {
	rows, err := s.DB.QueryContext(ctx, `
		SELECT id, car_id, url, events_json, enabled, created_at, updated_at
		FROM user_webhooks WHERE user_id = ? ORDER BY id DESC`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]domain.Webhook, 0)
	for rows.Next() {
		item, err := scanWebhook(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *WebhookRepo) UpdateWebhook(ctx context.Context, userID domain.UserID, id int64, patch WebhookPatch) (domain.Webhook, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.Webhook{}, err
	}
	defer tx.Rollback()
	current, err := scanWebhook(tx.QueryRowContext(ctx, `
		SELECT id, car_id, url, events_json, enabled, created_at, updated_at
		FROM user_webhooks WHERE id = ? AND user_id = ?`, id, userID))
	if err != nil {
		return domain.Webhook{}, err
	}
	if patch.URL != nil {
		current.URL, err = normalizeWebhookURL(*patch.URL)
		if err != nil {
			return domain.Webhook{}, err
		}
	}
	if patch.Events != nil {
		current.Events, err = normalizeWebhookEvents(*patch.Events)
		if err != nil {
			return domain.Webhook{}, err
		}
	}
	if patch.Enabled != nil {
		current.Enabled = *patch.Enabled
	}
	eventsJSON, err := json.Marshal(current.Events)
	if err != nil {
		return domain.Webhook{}, err
	}
	current.UpdatedAt = domain.Timestamp()
	_, err = tx.ExecContext(ctx, `
		UPDATE user_webhooks SET url = ?, events_json = ?, enabled = ?, updated_at = ?
		WHERE id = ? AND user_id = ?`,
		current.URL, string(eventsJSON), flagInt(current.Enabled), current.UpdatedAt, id, userID)
	if err != nil {
		return domain.Webhook{}, err
	}
	if err = tx.Commit(); err != nil {
		return domain.Webhook{}, err
	}
	return current, nil
}

func (s *WebhookRepo) DeleteWebhook(ctx context.Context, userID domain.UserID, id int64) error {
	result, err := s.DB.ExecContext(ctx, `DELETE FROM user_webhooks WHERE id = ? AND user_id = ?`, id, userID)
	if err != nil {
		return err
	}
	return checkDeleted(result, nil)
}

// Recheck ownership for account-wide hooks too, including between polling and
// claiming a job. Legacy sandbox envelopes may not include a car.
func (s *WebhookRepo) webhookAccessSQL() string {
	data := sqlJSONExtractText(s.IsPostgres(), "d.payload_json", "data")
	car := sqlJSONExtractText(s.IsPostgres(), data, "carId")
	return `((d.event_type LIKE 'fuel_checkout.%' AND ` + car + ` IS NULL) OR EXISTS (
		SELECT 1 FROM cars c WHERE c.id = CAST(` + car + ` AS BIGINT) AND c.user_id = w.user_id
		  AND c.archived_at IS NULL AND (w.car_id IS NULL OR w.car_id = c.id)))`
}

func (s *WebhookRepo) WebhookDeliveries(ctx context.Context, userID domain.UserID, webhookID int64) ([]domain.WebhookDelivery, error) {
	var exists bool
	if err := s.DB.QueryRowContext(ctx, `SELECT EXISTS (
		SELECT 1 FROM user_webhooks WHERE id = ? AND user_id = ?
	)`, webhookID, userID).Scan(&exists); err != nil {
		return nil, err
	}
	if !exists {
		return nil, ErrNotFound
	}
	rows, err := s.DB.QueryContext(ctx, `
		SELECT d.id, d.webhook_id, d.event_type, d.payload_json, d.status, d.attempts, d.next_attempt_at,
		       d.last_status_code, d.last_error, d.created_at, d.delivered_at
		FROM webhook_deliveries d JOIN user_webhooks w ON w.id = d.webhook_id
		WHERE d.webhook_id = ? AND w.user_id = ? AND `+s.webhookAccessSQL()+`
		ORDER BY d.id DESC LIMIT 100`, webhookID, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]domain.WebhookDelivery, 0)
	for rows.Next() {
		var item domain.WebhookDelivery
		var payload string
		var next, delivered sql.NullString
		var statusCode sql.NullInt64
		if err := rows.Scan(&item.ID, &item.WebhookID, &item.EventType, &payload, &item.Status,
			&item.Attempts, &next, &statusCode, &item.LastError, &item.CreatedAt, &delivered); err != nil {
			return nil, err
		}
		item.Payload = json.RawMessage(payload)
		if next.Valid {
			item.NextAttemptAt = &next.String
		}
		if statusCode.Valid {
			code := int(statusCode.Int64)
			item.LastStatusCode = &code
		}
		if delivered.Valid {
			item.DeliveredAt = &delivered.String
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

type webhookEnvelope struct {
	Event      string `json:"event"`
	OccurredAt string `json:"occurredAt"`
	Data       any    `json:"data"`
}

// enqueueWebhookEventTx adds one pending delivery per matching enabled webhook
// inside the caller's transaction, so state changes and outbox rows commit together.
func enqueueWebhookEventTx(ctx context.Context, tx *sql.Tx, userID domain.UserID, carID domain.CarID, eventType string, data any, now time.Time) error {
	if userID <= 0 || !domain.ValidWebhookEvent(eventType) {
		return nil
	}
	rows, err := tx.QueryContext(ctx, `
		SELECT id, car_id, events_json FROM user_webhooks
		WHERE user_id = ? AND enabled = 1 ORDER BY id`, userID)
	if err != nil {
		return err
	}
	var targets []int64
	for rows.Next() {
		var id int64
		var hookCar sql.NullInt64
		var eventsJSON string
		if err := rows.Scan(&id, &hookCar, &eventsJSON); err != nil {
			rows.Close()
			return err
		}
		if hookCar.Valid && domain.CarID(hookCar.Int64) != carID {
			continue
		}
		events, err := decodeWebhookEvents(eventsJSON)
		if err != nil {
			rows.Close()
			return err
		}
		if slices.Contains(events, eventType) {
			targets = append(targets, id)
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()
	if len(targets) == 0 {
		return nil
	}
	occurred := WebhookTime(now)
	payload, err := json.Marshal(webhookEnvelope{Event: eventType, OccurredAt: occurred, Data: data})
	if err != nil {
		return err
	}
	createdAt := domain.Timestamp()
	for _, webhookID := range targets {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO webhook_deliveries (webhook_id, event_type, payload_json, status, attempts, next_attempt_at, created_at)
			VALUES (?, ?, ?, 'pending', 0, ?, ?)`,
			webhookID, eventType, string(payload), occurred, createdAt)
		if err != nil {
			return err
		}
	}
	return nil
}

func (s *WebhookRepo) DueWebhookDeliveries(ctx context.Context, now string, limit int) ([]WebhookDeliveryJob, error) {
	if limit <= 0 {
		limit = 50
	}
	rows, err := s.DB.QueryContext(ctx, `
		SELECT d.id, d.webhook_id, d.event_type, d.payload_json, d.attempts, d.next_attempt_at,
		       w.url, w.secret_encrypted
		FROM webhook_deliveries d JOIN user_webhooks w ON w.id = d.webhook_id
		WHERE d.status = 'pending' AND w.enabled = 1
		  AND d.next_attempt_at IS NOT NULL AND d.next_attempt_at <= ? AND `+s.webhookAccessSQL()+`
		ORDER BY d.next_attempt_at, d.id LIMIT ?`, now, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	jobs := make([]WebhookDeliveryJob, 0)
	for rows.Next() {
		var job WebhookDeliveryJob
		var next sql.NullString
		if err := rows.Scan(&job.ID, &job.WebhookID, &job.EventType, &job.PayloadJSON, &job.Attempts,
			&next, &job.URL, &job.SecretEncrypted); err != nil {
			return nil, err
		}
		if next.Valid {
			job.NextAttemptAt = next.String
		}
		jobs = append(jobs, job)
	}
	return jobs, rows.Err()
}

func (s *WebhookRepo) ClaimWebhookDelivery(ctx context.Context, id int64, now, leaseUntil string) (bool, error) {
	result, err := s.DB.ExecContext(ctx, `
		UPDATE webhook_deliveries AS d SET next_attempt_at = ?
		WHERE id = ? AND status = 'pending' AND next_attempt_at IS NOT NULL AND next_attempt_at <= ?
		  AND EXISTS (SELECT 1 FROM user_webhooks w WHERE w.id = d.webhook_id AND w.enabled = 1
		      AND `+s.webhookAccessSQL()+`)`,
		leaseUntil, id, now)
	if err != nil {
		return false, err
	}
	affected, err := result.RowsAffected()
	return affected == 1, err
}

func (s *WebhookRepo) FinishWebhookDelivery(ctx context.Context, id int64, update WebhookDeliveryResult) error {
	var next, delivered any
	if update.NextAttemptAt != nil {
		next = *update.NextAttemptAt
	}
	if update.DeliveredAt != nil {
		delivered = *update.DeliveredAt
	}
	var statusCode any
	if update.LastStatusCode != nil {
		statusCode = *update.LastStatusCode
	}
	_, err := s.DB.ExecContext(ctx, `
		UPDATE webhook_deliveries
		SET status = ?, attempts = ?, next_attempt_at = ?, last_status_code = ?, last_error = ?, delivered_at = ?
		WHERE id = ? AND status = 'pending' AND next_attempt_at = ?`,
		update.Status, update.Attempts, next, statusCode, update.LastError, delivered, id, update.LeaseUntil)
	return err
}
