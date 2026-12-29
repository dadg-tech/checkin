package store

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"checkin/server/internal/domain"
)

const importWebhookLimit = 25

type importWebhookBudget struct{}

type deferredServiceWebhook struct{}

// A split payment sets the full visit amount after the log is saved. The caller
// enqueues the completed service once that total is stored.
func deferServiceWebhook(ctx context.Context) context.Context {
	return context.WithValue(ctx, deferredServiceWebhook{}, true)
}

// Import loops run sequentially in one transaction. Count actual record changes,
// not skipped rows or subscriptions. The final odometer change is independent.
func withImportWebhooks(ctx context.Context) context.Context {
	remaining := importWebhookLimit
	return context.WithValue(ctx, importWebhookBudget{}, &remaining)
}

// Only project owner-visible journal fields. Never serialize a full record or
// use the writing actor as the recipient on a shared car.
type recordWebhookData struct {
	CarID    domain.CarID    `json:"carId"`
	ID       int64           `json:"id"`
	Date     string          `json:"date"`
	Category string          `json:"category"`
	Amount   *domain.Kopecks `json:"amountMinor,omitempty"`
	Currency string          `json:"currency"`
	// Refund amounts are positive, as in the journal.
	RefundOf   *int64   `json:"refundOfExpenseId,omitempty"`
	Liters     *float64 `json:"liters,omitempty"`
	OdometerKm *int64   `json:"odometerKm,omitempty"`
	CreatedAt  string   `json:"createdAt"`
	UpdatedAt  string   `json:"updatedAt"`
	// Later changes from the same action may have been left out.
	LimitReached bool `json:"batchLimitReached,omitempty"`
}

func enqueueRecordWebhook(ctx context.Context, tx *sql.Tx, carID domain.CarID, event string, id int64) error {
	if event == domain.WebhookEventServiceCompleted && ctx.Value(deferredServiceWebhook{}) != nil {
		return nil
	}
	data := recordWebhookData{CarID: carID, ID: id}
	if remaining, ok := ctx.Value(importWebhookBudget{}).(*int); ok {
		if *remaining == 0 {
			return nil
		}
		*remaining--
		data.LimitReached = *remaining == 0
	}
	query := `SELECT c.user_id, r.entry_date, r.category, r.amount_kopecks, r.ledger_currency,
		r.liters_ml, r.odometer_km, r.refund_of_expense_id, r.created_at, r.updated_at FROM expenses r`
	if event == domain.WebhookEventServiceCompleted {
		query = `SELECT c.user_id, r.done_date, r.kind, r.amount_kopecks, c.currency,
			NULL, r.odometer_km, NULL, r.created_at, r.updated_at FROM service_logs r`
	}
	var owner domain.UserID
	var ml *int64
	err := tx.QueryRowContext(ctx, query+`
		JOIN cars c ON c.id = r.car_id WHERE r.car_id = ? AND r.id = ? AND c.archived_at IS NULL
		AND EXISTS (SELECT 1 FROM user_webhooks w WHERE w.user_id = c.user_id AND w.enabled = 1)`,
		carID, id).Scan(&owner, &data.Date, &data.Category, &data.Amount, &data.Currency,
		&ml, &data.OdometerKm, &data.RefundOf, &data.CreatedAt, &data.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	data.Liters = domain.Liters(ml)
	return enqueueWebhookEventTx(ctx, tx, owner, carID, event, data, time.Now())
}

type odometerWebhookData struct {
	CarID      domain.CarID `json:"carId"`
	Date       *string      `json:"date"`
	OdometerKm int64        `json:"odometerKm"`
	UpdatedAt  string       `json:"updatedAt"`
}
