package httpapi

import (
	"context"
	"fmt"
	"io"
	"time"

	"checkin/server/internal/receipts"
	"checkin/server/internal/store"
)

type operatorMetrics struct {
	ReminderQueue *store.ReminderQueueMetrics `json:"reminderQueue,omitempty"`
	WALBytes      *int64                      `json:"sqliteWalBytes,omitempty"`
	OCRBusy       int                         `json:"ocrBusy"`
	OCRCapacity   int                         `json:"ocrCapacity"`
}

func (a *opsAPI) operatorMetrics(ctx context.Context) operatorMetrics {
	ctx, cancel := context.WithTimeout(ctx, 250*time.Millisecond)
	defer cancel()
	var m operatorMetrics
	m.ReminderQueue, _ = a.store.ReminderQueueMetrics(ctx)
	if size, err := a.store.WALBytes(); err == nil {
		m.WALBytes = &size
	}
	m.OCRBusy, m.OCRCapacity = receipts.OCRSlots(a.receipts)
	return m
}

func (m operatorMetrics) writePrometheus(w io.Writer) {
	gauge := func(name, help string, value int64) {
		fmt.Fprintf(w, "# HELP checkin_%[1]s %[2]s\n# TYPE checkin_%[1]s gauge\ncheckin_%[1]s %[3]d\n", name, help, value)
	}
	if q := m.ReminderQueue; q != nil {
		gauge("reminder_jobs_due", "Eligible reminder jobs due now, including next-tick wakeups.", q.Due)
		gauge("reminder_oldest_job_lag_seconds", "Age of the oldest due reminder deadline.", q.OldestLagSeconds)
		gauge("reminder_outbox_pending", "Pending reminder deliveries.", q.Pending)
		gauge("reminder_outbox_sending", "Reminder deliveries marked sending.", q.Sending)
		gauge("reminder_outbox_stuck", "Sending deliveries without a matching live sender lease.", q.Stuck)
		gauge("reminder_outbox_uncertain", "Reminder deliveries with unknown outcome.", q.Uncertain)
	}
	if m.WALBytes != nil {
		gauge("sqlite_wal_bytes", "SQLite WAL file length in bytes.", *m.WALBytes)
	}
	gauge("ocr_slots_busy", "Occupied local Tesseract slots.", int64(m.OCRBusy))
	gauge("ocr_slots_capacity", "Configured local Tesseract slots.", int64(m.OCRCapacity))
}
