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

type HistorySelectionInput struct {
	RecipientID domain.UserID `json:"recipientId"`
	WorkIDs     []int64       `json:"workIds"`
	ReadingIDs  []int64       `json:"readingIds"`
}

type HistoryRecord struct {
	Kind       string `json:"kind"`
	Date       string `json:"date"`
	OdometerKm *int64 `json:"odometerKm"`
	Source     string `json:"source"`
	Archived   bool   `json:"archived"`
}

type historySnapshotRecord struct {
	HistoryRecord
	CreatedAt string `json:"createdAt"`
}

type HistoryTransferPreview struct {
	Name      string          `json:"name,omitempty"`
	Records   []HistoryRecord `json:"records,omitempty"`
	SignIn    bool            `json:"signIn,omitempty"`
	ExpiresAt int64           `json:"expiresAt,omitempty"`
}

func (s *SharingRepo) PreviewHistoryTransfer(ctx context.Context, token string, buyerID domain.UserID) (HistoryTransferPreview, error) {
	source, err := lookupHistoryTransfer(ctx, s.DB, token)
	if err != nil {
		return HistoryTransferPreview{}, err
	}
	if source.recipient == 0 {
		return HistoryTransferPreview{Name: source.name}, nil
	}
	if buyerID == 0 {
		return HistoryTransferPreview{SignIn: true}, nil
	}
	if buyerID != source.recipient {
		return HistoryTransferPreview{}, ErrNotFound
	}
	var snapshot []historySnapshotRecord
	if err := json.Unmarshal([]byte(source.selection), &snapshot); err != nil {
		return HistoryTransferPreview{}, err
	}
	records := make([]HistoryRecord, 0, len(snapshot))
	for _, row := range snapshot {
		records = append(records, row.HistoryRecord)
	}
	return HistoryTransferPreview{Records: records, ExpiresAt: source.expiresAt}, nil
}

func (s *SharingRepo) CreateSelectiveHistoryTransfer(ctx context.Context, ownerID domain.UserID, carID domain.CarID, input HistorySelectionInput) (string, error) {
	if input.RecipientID <= 0 || input.RecipientID == ownerID || len(input.WorkIDs)+len(input.ReadingIDs) > 1000 {
		return "", &domain.ValidationError{Field: "recipientId", Message: "Укажите другого получателя и выберите до 1000 записей."}
	}
	if len(input.WorkIDs)+len(input.ReadingIDs) == 0 {
		return "", ErrHistoryEmpty
	}
	return s.createHistoryTransfer(ctx, ownerID, carID, &input)
}

func historySelection(ctx context.Context, tx *sql.Tx, pg bool, carID domain.CarID, input HistorySelectionInput) (string, error) {
	var recipient domain.UserID
	err := tx.QueryRowContext(ctx, "SELECT id FROM users WHERE id = ?", input.RecipientID).Scan(&recipient)
	if errors.Is(err, sql.ErrNoRows) {
		return "", &domain.ValidationError{Field: "recipientId", Message: "Аккаунт получателя не найден."}
	}
	if err != nil {
		return "", err
	}
	today := domain.Today()
	works, _, err := queryServiceBookWorks(ctx, tx, pg, carID, today, false, false)
	if err != nil {
		return "", err
	}
	readings, err := queryServiceBookReadings(ctx, tx, carID, today)
	if err != nil {
		return "", err
	}
	records := make([]historySnapshotRecord, 0, len(input.WorkIDs)+len(input.ReadingIDs))
	for _, work := range works {
		if slices.Contains(input.WorkIDs, work.ID) {
			records = append(records, historySnapshotRecord{HistoryRecord{string(work.Kind), work.DoneDate, work.OdometerKm, work.Evidence, work.Archived}, work.createdAt})
		}
	}
	for _, reading := range readings {
		if slices.Contains(input.ReadingIDs, reading.ID) {
			createdAt := reading.createdAt
			if reading.CaptureSource != "" {
				createdAt = reading.createdDate
			}
			records = append(records, historySnapshotRecord{HistoryRecord{"odometer", reading.RecordedDate, &reading.OdometerKm, reading.provenance(), reading.Archived}, createdAt})
		}
	}
	if len(records) != len(input.WorkIDs)+len(input.ReadingIDs) {
		return "", &domain.ValidationError{Field: "workIds", Message: "Некоторые записи недоступны для передачи. Обновите журнал."}
	}
	slices.SortStableFunc(records, func(a, b historySnapshotRecord) int { return -strings.Compare(a.Date, b.Date) })
	payload, err := json.Marshal(records)
	return string(payload), err
}

func (src historyVehicle) copySelection(ctx context.Context, tx *sql.Tx, buyer domain.User) (domain.CarOption, error) {
	var records []historySnapshotRecord
	if err := json.Unmarshal([]byte(src.selection), &records); err != nil {
		return domain.CarOption{}, err
	}
	src.name, src.spec = defaultCarName, ""
	car, err := src.destination(ctx, tx, buyer)
	if err != nil {
		return car, err
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	ctx = withImportWebhooks(ctx)
	for _, record := range records {
		if record.Kind == "odometer" {
			source := record.Source
			var captureSource *string
			if source == string(domain.TelemetryHomeAssistant) {
				captureSource = &record.Source
				source = "manual"
			}
			_, err = tx.ExecContext(ctx, `
				INSERT INTO odometer_readings (car_id, odometer_km, recorded_date, created_at, source, handover_capture_source)
				VALUES (?, ?, ?, ?, ?, ?)`, car.ID, record.OdometerKm, record.Date, record.CreatedAt, source, captureSource)
		} else {
			title := "Service / ТО"
			if record.Kind == "repair" {
				title = "Repair / Ремонт"
			}
			var id int64
			err = tx.QueryRowContext(ctx, `
				INSERT INTO service_logs (car_id, kind, title, done_date, odometer_km, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`, car.ID, record.Kind, title, record.Date, record.OdometerKm, record.CreatedAt, now).Scan(&id)
			if err == nil {
				err = enqueueRecordWebhook(ctx, tx, car.ID, domain.WebhookEventServiceCompleted, id)
			}
		}
		if err != nil {
			return car, err
		}
	}
	return car, reconcileOdometer(ctx, tx, car.ID)
}
