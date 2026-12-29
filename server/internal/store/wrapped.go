package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"checkin/server/internal/domain"
)

type AnnualWrappedSnapshot struct {
	ID             int64         `json:"id"`
	CarID          domain.CarID  `json:"carId"`
	UserID         domain.UserID `json:"userId"`
	Year           int           `json:"year"`
	PayloadJSON    string        `json:"-"`
	ShareTokenHash *string       `json:"-"`
	IncludeAmounts bool          `json:"includeAmounts"`
	CreatedAt      string        `json:"createdAt"`
	UpdatedAt      string        `json:"updatedAt"`
}

// knownFuelBrands maps lower-case substrings found in fuel labels to a
// canonical brand. Only these labels are extracted from free-form comments so
// private notes never enter the annual report.
var knownFuelBrands = []struct {
	keys  []string
	brand string
}{
	{[]string{"газпромнефть", "газпром нефть", "gazpromneft", "gpn"}, "Газпромнефть"},
	{[]string{"лукойл", "lukoil"}, "Лукойл"},
	{[]string{"роснефть", "rosneft"}, "Роснефть"},
	{[]string{"татнефть", "tatneft"}, "Татнефть"},
	{[]string{"башнефть", "bashneft"}, "Башнефть"},
	{[]string{"тебойл", "teboil"}, "Teboil"},
	{[]string{"шелл", "shell"}, "Shell"},
	{[]string{"несте", "neste"}, "Neste"},
	{[]string{"трасса", "trassa"}, "Трасса"},
	{[]string{"ирбис", "irbis"}, "IRBIS"},
	{[]string{"нефтьмагистраль", "neftmagistral"}, "Нефтьмагистраль"},
}

func fuelLabels(subcategory, comment string) (brand, station string) {
	trimmedSubcategory := strings.TrimSpace(subcategory)
	if len([]rune(trimmedSubcategory)) > 60 || strings.ContainsAny(trimmedSubcategory, "\r\n") {
		trimmedSubcategory = ""
	}
	haystack := strings.ToLower(trimmedSubcategory + " " + comment)
	for _, entry := range knownFuelBrands {
		for _, key := range entry.keys {
			if strings.Contains(haystack, key) {
				brand = entry.brand
				break
			}
		}
		if brand != "" {
			break
		}
	}
	if brand == "" && trimmedSubcategory != "" {
		brand = trimmedSubcategory
	}
	if trimmedSubcategory != "" && !strings.ContainsAny(trimmedSubcategory, "АИ-") {
		station = trimmedSubcategory
	}
	if station == "" {
		station = brand
	}
	return brand, station
}

func (s *WrappedRepo) AnnualWrappedInput(ctx context.Context, year int) (domain.AnnualWrappedInput, error) {
	if year < 2000 || year > 9999 {
		return domain.AnnualWrappedInput{}, &domain.ValidationError{Field: "year", Message: "Укажите год с 2000 по 9999."}
	}
	currency, err := s.currency(ctx, s.DB)
	if err != nil {
		return domain.AnnualWrappedInput{}, err
	}
	from := formatYearStart(year - 1)
	to := formatYearEnd(year)
	expenses, err := expensesForExport(ctx, s.DB, s.isPG(), s.scope.CarID, "", from, to, nil)
	if err != nil {
		return domain.AnnualWrappedInput{}, err
	}
	readings, err := listReadings(ctx, s.DB, s.scope.CarID)
	if err != nil {
		return domain.AnnualWrappedInput{}, err
	}
	book, err := buildServiceBook(ctx, s.DB, s.isPG(), s.scope.CarID)
	if err != nil {
		return domain.AnnualWrappedInput{}, err
	}
	input := domain.AnnualWrappedInput{Year: year, Currency: currency}
	for _, expense := range expenses {
		if len(expense.Date) < 4 || (expense.Date[:4] != formatYear(year-1) && expense.Date[:4] != formatYear(year)) {
			continue
		}
		item := domain.AnnualWrappedExpense{
			ID: expense.ID, Date: expense.Date, Category: expense.Category,
			AmountKopecks: expense.Amount, Refund: expense.RefundOfExpenseID != nil || expense.IsRefund,
			LitersML: expense.LitersML,
		}
		if expense.Category == domain.Fuel {
			item.FuelBrand, item.FuelStation = fuelLabels(expense.Subcategory, expense.Comment)
		}
		input.Expenses = append(input.Expenses, item)
	}
	for _, reading := range readings {
		if len(reading.RecordedDate) < 4 || reading.RecordedDate > formatYearEnd(year) {
			continue
		}
		input.Readings = append(input.Readings, domain.AnnualWrappedReading{ID: reading.ID, Date: reading.RecordedDate, OdometerKm: reading.OdometerKm})
	}
	for _, work := range book.Works {
		if len(work.DoneDate) < 4 || (work.DoneDate[:4] != formatYear(year-1) && work.DoneDate[:4] != formatYear(year)) {
			continue
		}
		amount := work.AmountKopecks
		if amount == nil {
			amount = work.PublishedAmount
		}
		input.ServiceLogs = append(input.ServiceLogs, domain.AnnualWrappedServiceLog{
			ID: work.ID, Date: work.DoneDate, Kind: work.Kind, Title: work.Title, AmountKopecks: amount,
		})
	}
	return input, nil
}

func formatYear(year int) string {
	if year < 1000 {
		return "0000"
	}
	digits := [4]byte{}
	value := year
	for i := 3; i >= 0; i-- {
		digits[i] = byte('0' + value%10)
		value /= 10
	}
	return string(digits[:])
}

func formatYearStart(year int) string { return formatYear(year) + "-01-01" }
func formatYearEnd(year int) string   { return formatYear(year) + "-12-31" }

// ShareAnnualWrapped stores the redacted card payload and returns the only
// plaintext copy of the share token. Only its SHA-256 digest is persisted.
func (s *WrappedRepo) ShareAnnualWrapped(ctx context.Context, year int, payload []byte, includeAmounts bool) (string, error) {
	if err := s.requireOwner(ctx); err != nil {
		return "", err
	}
	if !json.Valid(payload) {
		return "", errors.New("annual wrapped payload is not valid JSON")
	}
	token, err := newShareToken()
	if err != nil {
		return "", err
	}
	hash := linkDigest(token)
	now := domain.Timestamp()
	includeValue := 0
	if includeAmounts {
		includeValue = 1
	}
	var id int64
	err = s.DB.QueryRowContext(ctx, `
		INSERT INTO annual_wrapped_snapshots
			(car_id, user_id, year, payload_json, share_token_hash, include_amounts, created_at, updated_at)
		SELECT id, ?, ?, ?, ?, ?, ?, ? FROM cars
		WHERE id = ? AND user_id = ? AND archived_at IS NULL
		ON CONFLICT (car_id, year) DO UPDATE SET
			payload_json = excluded.payload_json,
			share_token_hash = excluded.share_token_hash,
			include_amounts = excluded.include_amounts,
			updated_at = excluded.updated_at
		RETURNING id`,
		s.scope.UserID, year, string(payload), hash, includeValue, now, now,
		s.scope.CarID, s.scope.UserID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", err
	}
	return token, nil
}

func (s *WrappedRepo) AnnualWrappedSnapshot(ctx context.Context, year int) (*AnnualWrappedSnapshot, error) {
	var snapshot AnnualWrappedSnapshot
	var hash sql.NullString
	var includeValue int64
	err := s.DB.QueryRowContext(ctx, `
		SELECT id, car_id, user_id, year, payload_json, share_token_hash, include_amounts, created_at, updated_at
		FROM annual_wrapped_snapshots WHERE car_id = ? AND year = ?`,
		s.scope.CarID, year).Scan(
		&snapshot.ID, &snapshot.CarID, &snapshot.UserID, &snapshot.Year, &snapshot.PayloadJSON,
		&hash, &includeValue, &snapshot.CreatedAt, &snapshot.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if hash.Valid {
		snapshot.ShareTokenHash = &hash.String
	}
	snapshot.IncludeAmounts = includeValue != 0
	return &snapshot, nil
}

// AnnualWrappedByToken resolves a public share token to its stored snapshot.
// It re-applies the share redaction rules before returning the payload.
func (s *SharingRepo) AnnualWrappedByToken(ctx context.Context, token string) (domain.AnnualWrappedReport, error) {
	if len(token) < 16 || len(token) > 200 {
		return domain.AnnualWrappedReport{}, ErrNotFound
	}
	var payload string
	err := s.DB.QueryRowContext(ctx, `
		SELECT s.payload_json
		FROM annual_wrapped_snapshots s
		JOIN cars c ON c.id = s.car_id
		WHERE s.share_token_hash = ? AND c.archived_at IS NULL`,
		linkDigest(token)).Scan(&payload)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.AnnualWrappedReport{}, ErrNotFound
	}
	if err != nil {
		return domain.AnnualWrappedReport{}, err
	}
	var report domain.AnnualWrappedReport
	if err := json.Unmarshal([]byte(payload), &report); err != nil {
		return domain.AnnualWrappedReport{}, ErrNotFound
	}
	return domain.SanitizeAnnualWrappedForShare(report), nil
}
