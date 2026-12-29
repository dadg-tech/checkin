package store

import (
	"context"
	"database/sql"
	"net/url"
	"regexp"
	"strings"
	"unicode"

	"checkin/server/internal/domain"
)

// Keep the original PartInput JSON field order for existing work order hashes.
type PartInput struct {
	ServiceLogID int64              `json:"serviceLogId"`
	Zone         domain.ServiceZone `json:"zone"`
	Name         string             `json:"name"`
	SKU          string             `json:"sku"`
	Amount       *domain.Kopecks    `json:"amountKopecks"`
	PurchaseURL  string             `json:"purchaseUrl"`
	Manufacturer string             `json:"manufacturer,omitempty"`
	Side         string             `json:"side,omitempty"`
	Axle         string             `json:"axle,omitempty"`
}

type PartCandidateInput struct {
	Zone         domain.ServiceZone `json:"zone"`
	Name         string             `json:"name"`
	SKU          string             `json:"sku"`
	PurchaseURL  string             `json:"purchaseUrl"`
	Manufacturer string             `json:"manufacturer,omitempty"`
	Side         string             `json:"side,omitempty"`
	Axle         string             `json:"axle,omitempty"`
	Amount       *domain.Kopecks    `json:"amountKopecks,omitempty"`
	Tier         string             `json:"tier,omitempty"`

	// Presence flags allow HTTP clients to clear individual fields.
	PurchaseURLSet bool `json:"-"`
	AmountSet      bool `json:"-"`
	TierSet        bool `json:"-"`
}

type InstalledPart struct {
	PartInput
	ID         string `json:"id"`
	ExpenseID  *int64 `json:"expenseId"`
	DoneDate   string `json:"doneDate"`
	OdometerKm *int64 `json:"odometerKm"`
}

var partID = regexp.MustCompile("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")

// Control characters are forbidden in part names. Preserve old keys byte for
// byte and distinguish an unspecified position from either side or axle.
func partPositionKey(name, side, axle string) string {
	key := strings.ToLower(name)
	if side != "" || axle != "" {
		key += "\x1f" + side + "\x1f" + axle
	}
	return key
}

func (p *PartCandidateInput) validate(id string) error {
	if !partID.MatchString(id) {
		return &domain.ValidationError{Field: "id", Message: "Некорректный идентификатор детали."}
	}
	if err := domain.ValidateServiceZones([]domain.ServiceZone{p.Zone}); err != nil {
		return err
	}
	if p.Side != "" && p.Side != "left" && p.Side != "right" {
		return &domain.ValidationError{Field: "side", Message: "Выберите левую или правую сторону."}
	}
	if p.Axle != "" && p.Axle != "front" && p.Axle != "rear" {
		return &domain.ValidationError{Field: "axle", Message: "Выберите переднюю или заднюю ось."}
	}
	if p.Zone == "front" && p.Axle == "rear" || p.Zone == "rear" && p.Axle == "front" {
		return &domain.ValidationError{Field: "axle", Message: "Ось не совпадает с выбранной подвеской."}
	}
	p.Name, p.SKU, p.PurchaseURL = strings.TrimSpace(p.Name), strings.TrimSpace(p.SKU), strings.TrimSpace(p.PurchaseURL)
	if p.Name == "" || strings.IndexFunc(p.Name, unicode.IsControl) >= 0 {
		return &domain.ValidationError{Field: "name", Message: "Укажите название детали в одну строку."}
	}
	p.Name = strings.Join(strings.Fields(p.Name), " ")
	if err := domain.ValidateLength("name", p.Name, 120); err != nil {
		return err
	}
	if p.SKU == "" || strings.IndexFunc(p.SKU, unicode.IsControl) >= 0 {
		return &domain.ValidationError{Field: "sku", Message: "Укажите артикул в одну строку."}
	}
	if err := domain.ValidateLength("sku", p.SKU, 80); err != nil {
		return err
	}
	p.Manufacturer = strings.TrimSpace(p.Manufacturer)
	if strings.IndexFunc(p.Manufacturer, unicode.IsControl) >= 0 {
		return &domain.ValidationError{Field: "manufacturer", Message: "Укажите производителя в одну строку."}
	}
	if err := domain.ValidateLength("manufacturer", p.Manufacturer, 80); err != nil {
		return err
	}
	if p.Amount != nil && (*p.Amount <= 0 || *p.Amount > domain.MaxExpectedAmountKopecks) {
		return &domain.ValidationError{Field: "amountKopecks", Message: "Проверьте цену детали."}
	}
	switch p.Tier {
	case "", "oem", "brand", "analog":
	default:
		return &domain.ValidationError{Field: "tier", Message: "Выберите категорию детали."}
	}
	if p.PurchaseURL != "" {
		u, err := url.Parse(p.PurchaseURL)
		if err != nil || len(p.PurchaseURL) > 2048 || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || strings.ContainsAny(p.PurchaseURL, " \\") {
			return &domain.ValidationError{Field: "purchaseUrl", Message: "Укажите ссылку на товар с https:// без логина и пароля."}
		}
	}
	return nil
}

// Installations inherit mileage and date from the log. Their price is informational,
// never a second payment for a visit that already exists in the garage.
func (s *MaintenanceRepo) Parts(ctx context.Context) ([]InstalledPart, error) {
	rows, err := s.DB.QueryContext(ctx, `
		SELECT p.id, p.service_log_id, p.zone, p.name, p.sku, p.amount_kopecks, p.purchase_url,
		       p.manufacturer, p.side, p.axle, `+linkedExpenseID+`, sl.done_date, sl.odometer_km
		FROM installed_parts p
		JOIN service_logs sl ON sl.car_id = p.car_id AND sl.id = p.service_log_id
		WHERE p.car_id = ? ORDER BY sl.done_date DESC, sl.id DESC, p.name_key, p.id`, s.scope.CarID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]InstalledPart, 0)
	for rows.Next() {
		var p InstalledPart
		if err := rows.Scan(&p.ID, &p.ServiceLogID, &p.Zone, &p.Name, &p.SKU, &p.Amount,
			&p.PurchaseURL, &p.Manufacturer, &p.Side, &p.Axle, &p.ExpenseID, &p.DoneDate, &p.OdometerKm); err != nil {
			return nil, err
		}
		items = append(items, p)
	}
	return items, rows.Err()
}

func (s *MaintenanceRepo) writePart(ctx context.Context, write func(*sql.Tx) error) error {
	if err := s.requireOwner(ctx); err != nil {
		return err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return err
	}
	if err := write(tx); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *MaintenanceRepo) SavePart(ctx context.Context, id string, p PartInput) error {
	return s.writePart(ctx, func(tx *sql.Tx) error {
		return s.savePartTx(ctx, tx, id, p)
	})
}

func (s *carCore) savePartTx(ctx context.Context, tx *sql.Tx, id string, input PartInput) error {
	if input.ServiceLogID <= 0 {
		return &domain.ValidationError{Field: "serviceLogId", Message: "Выберите выполненную работу."}
	}
	if input.Amount != nil && (*input.Amount <= 0 || *input.Amount > domain.MaxExpectedAmountKopecks) {
		return &domain.ValidationError{Field: "amountKopecks", Message: "Проверьте цену детали."}
	}
	p := PartCandidateInput{
		Zone: input.Zone, Name: input.Name, SKU: input.SKU, PurchaseURL: input.PurchaseURL,
		Manufacturer: input.Manufacturer, Side: input.Side, Axle: input.Axle,
	}
	if err := p.validate(id); err != nil {
		return err
	}
	carID, key := s.scope.CarID, partPositionKey(p.Name, p.Side, p.Axle)
	var validLog, duplicate bool
	err := tx.QueryRowContext(ctx, `
		SELECT EXISTS (SELECT 1 FROM service_logs WHERE car_id=?1 AND id=?2 AND kind IN ('service','repair')),
		       EXISTS (SELECT 1 FROM installed_parts WHERE car_id=?1 AND service_log_id=?2 AND zone=?3 AND name_key=?4 AND id<>?5)`,
		carID, input.ServiceLogID, p.Zone, key, id).Scan(&validLog, &duplicate)
	if err != nil {
		return err
	}
	if !validLog {
		return ErrNotFound
	}
	if duplicate {
		return &domain.ValidationError{Field: "name", Message: "Деталь с таким названием уже есть в этой работе. Уточните её положение или выберите другую работу."}
	}
	_, err = tx.ExecContext(ctx, `
		INSERT INTO installed_parts (car_id, id, service_log_id, zone, name, name_key, sku, amount_kopecks, purchase_url,
			manufacturer, side, axle)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (car_id, id) DO UPDATE SET service_log_id=excluded.service_log_id, zone=excluded.zone,
			name=excluded.name, name_key=excluded.name_key, sku=excluded.sku,
			manufacturer=excluded.manufacturer, side=excluded.side, axle=excluded.axle,
			amount_kopecks=excluded.amount_kopecks, purchase_url=excluded.purchase_url`,
		carID, id, input.ServiceLogID, p.Zone, p.Name, key, p.SKU, input.Amount, p.PurchaseURL, p.Manufacturer, p.Side, p.Axle)
	return err
}

func (s *MaintenanceRepo) DeletePart(ctx context.Context, id string) error {
	return s.writePart(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "DELETE FROM installed_parts WHERE car_id=? AND id=?", s.scope.CarID, id)
		return err
	})
}
