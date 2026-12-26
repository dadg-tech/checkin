package httpapi

import (
	"checkin/server/internal/ops"
	"checkin/server/internal/receipts"
)

// financeAPI owns expenses, receipts, bank imports, CSV and analytics
// handlers. Persistence goes through the narrow finance store and car ports.
type financeAPI struct {
	*aiAccess
	*fileInput
	store    financeStore
	receipts receipts.Recognizer
	metrics  *ops.Metrics
}
