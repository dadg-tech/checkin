package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"strings"
	"time"

	"checkin/server/internal/domain"
)

var ErrTransferOfferUnavailable = errors.New("transfer offer is no longer available")

const (
	transferOfferTTL      = 7 * 24 * time.Hour
	transferOfferTokenLen = 43
)

// TransferOfferScope selects which private garage records a buyer receives.
// IncludeAmounts and IncludeNotes default to false and must be opted into.
type TransferOfferScope struct {
	IncludeServiceHistory  bool `json:"includeServiceHistory"`
	IncludeMaintenancePlan bool `json:"includeMaintenancePlan"`
	IncludeParts           bool `json:"includeParts"`
	IncludeWarranties      bool `json:"includeWarranties"`
	IncludeAmounts         bool `json:"includeAmounts"`
	IncludeNotes           bool `json:"includeNotes"`
}

// TransferOfferInput uses pointers so omitted fields keep their secure defaults.
type TransferOfferInput struct {
	IncludeServiceHistory  *bool `json:"includeServiceHistory"`
	IncludeMaintenancePlan *bool `json:"includeMaintenancePlan"`
	IncludeParts           *bool `json:"includeParts"`
	IncludeWarranties      *bool `json:"includeWarranties"`
	IncludeAmounts         *bool `json:"includeAmounts"`
	IncludeNotes           *bool `json:"includeNotes"`
}

func (in TransferOfferInput) scope() TransferOfferScope {
	value := func(p *bool, fallback bool) bool {
		if p == nil {
			return fallback
		}
		return *p
	}
	return TransferOfferScope{
		IncludeServiceHistory:  value(in.IncludeServiceHistory, true),
		IncludeMaintenancePlan: value(in.IncludeMaintenancePlan, false),
		IncludeParts:           value(in.IncludeParts, false),
		IncludeWarranties:      value(in.IncludeWarranties, false),
		IncludeAmounts:         value(in.IncludeAmounts, false),
		IncludeNotes:           value(in.IncludeNotes, false),
	}
}

type TransferOffer struct {
	ID     int64        `json:"id"`
	CarID  domain.CarID `json:"carId"`
	Status string       `json:"status"`
	TransferOfferScope
	BuyerUserID   *domain.UserID `json:"buyerUserId,omitempty"`
	AcceptedCarID *domain.CarID  `json:"acceptedCarId,omitempty"`
	CreatedAt     string         `json:"createdAt"`
	ExpiresAt     string         `json:"expiresAt"`
	AcceptedAt    *string        `json:"acceptedAt,omitempty"`
	RevokedAt     *string        `json:"revokedAt,omitempty"`
}

type TransferOfferCreated struct {
	TransferOffer
	Token string `json:"token"`
}

type TransferOfferCar struct {
	Name       string `json:"name"`
	Spec       string `json:"spec"`
	OdometerKm int64  `json:"odometerKm"`
	MaskedVIN  string `json:"maskedVin"`
}

type TransferOfferPreview struct {
	Car                TransferOfferCar         `json:"car"`
	Scope              TransferOfferScope       `json:"scope"`
	Status             string                   `json:"status"`
	CreatedAt          string                   `json:"createdAt"`
	ExpiresAt          string                   `json:"expiresAt"`
	TransparencyIndex  domain.TransparencyIndex `json:"transparencyIndex"`
	TotalAmountKopecks *domain.Kopecks          `json:"totalAmountKopecks,omitempty"`
}

type transferOfferRecord struct {
	id            int64
	carID         domain.CarID
	sellerID      domain.UserID
	status        string
	scope         TransferOfferScope
	buyerID       sql.NullInt64
	acceptedCarID sql.NullInt64
	createdAt     string
	expiresAt     int64
	acceptedAt    sql.NullString
	revokedAt     sql.NullString
	name          string
	spec          string
	vin           string
	plate         string
	odometerKm    int64
	archivedAt    sql.NullString
}

func offerTime(unix int64) string {
	return time.Unix(unix, 0).UTC().Format(time.RFC3339)
}

func maskOfferVIN(vin string) string {
	if len(vin) != 17 {
		return ""
	}
	return vin[:3] + "••••••••••" + vin[13:]
}

func transferOfferSelectColumns() string {
	return `o.id, o.car_id, o.seller_user_id, o.status,
		o.include_service_history, o.include_maintenance_plan, o.include_parts,
		o.include_warranties, o.include_amounts, o.include_notes,
		o.buyer_user_id, o.accepted_car_id, o.created_at, o.expires_at,
		o.accepted_at, o.revoked_at, c.name, c.spec, c.vin, c.plate, c.odometer_km, c.archived_at`
}

func scanTransferOfferRow(scan func(dest ...any) error) (transferOfferRecord, error) {
	var r transferOfferRecord
	var service, maintenance, parts, warranties, amounts, notes int
	err := scan(&r.id, &r.carID, &r.sellerID, &r.status,
		&service, &maintenance, &parts, &warranties, &amounts, &notes,
		&r.buyerID, &r.acceptedCarID, &r.createdAt, &r.expiresAt,
		&r.acceptedAt, &r.revokedAt, &r.name, &r.spec, &r.vin, &r.plate, &r.odometerKm, &r.archivedAt)
	if err != nil {
		return r, err
	}
	r.scope = TransferOfferScope{
		IncludeServiceHistory:  service != 0,
		IncludeMaintenancePlan: maintenance != 0,
		IncludeParts:           parts != 0,
		IncludeWarranties:      warranties != 0,
		IncludeAmounts:         amounts != 0,
		IncludeNotes:           notes != 0,
	}
	return r, nil
}

func loadTransferOfferByToken(ctx context.Context, db rowQuerier, token string) (transferOfferRecord, error) {
	if len(token) != transferOfferTokenLen {
		return transferOfferRecord{}, ErrNotFound
	}
	digest := sha256.Sum256([]byte(token))
	row := db.QueryRowContext(ctx, `
		SELECT `+transferOfferSelectColumns()+`
		FROM car_transfer_offers o JOIN cars c ON c.id = o.car_id
		WHERE o.token_hash = ?`, digest[:])
	offer, err := scanTransferOfferRow(row.Scan)
	if errors.Is(err, sql.ErrNoRows) {
		return transferOfferRecord{}, ErrNotFound
	}
	return offer, err
}

func transferOfferView(r transferOfferRecord, now int64) TransferOffer {
	status := r.status
	if status == "active" && r.expiresAt <= now {
		status = "expired"
	}
	offer := TransferOffer{
		ID: r.id, CarID: r.carID, Status: status, TransferOfferScope: r.scope,
		CreatedAt: r.createdAt, ExpiresAt: offerTime(r.expiresAt),
	}
	if r.buyerID.Valid {
		id := domain.UserID(r.buyerID.Int64)
		offer.BuyerUserID = &id
	}
	if r.acceptedCarID.Valid {
		id := domain.CarID(r.acceptedCarID.Int64)
		offer.AcceptedCarID = &id
	}
	if r.acceptedAt.Valid {
		value := r.acceptedAt.String
		offer.AcceptedAt = &value
	}
	if r.revokedAt.Valid {
		value := r.revokedAt.String
		offer.RevokedAt = &value
	}
	return offer
}

func (s *SharingRepo) CreateTransferOffer(ctx context.Context, ownerID domain.UserID, carID domain.CarID, input TransferOfferInput) (TransferOfferCreated, error) {
	if err := s.checkTransferOwner(ctx, ownerID, carID); err != nil {
		return TransferOfferCreated{}, err
	}
	token, err := newShareToken()
	if err != nil {
		return TransferOfferCreated{}, err
	}
	scope := input.scope()
	digest := sha256.Sum256([]byte(token))
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return TransferOfferCreated{}, err
	}
	defer tx.Rollback()
	owner, err := s.queryUser(ctx, tx, ownerID)
	if err != nil {
		return TransferOfferCreated{}, err
	}
	if !owner.Access.AllowsWrite() {
		return TransferOfferCreated{}, domain.ErrAccessReadOnly
	}
	createdAt := domain.Timestamp()
	expiresAt := time.Now().Add(transferOfferTTL).Unix()
	var id int64
	err = tx.QueryRowContext(ctx, `
		INSERT INTO car_transfer_offers (
			car_id, seller_user_id, token_hash, status,
			include_service_history, include_maintenance_plan, include_parts,
			include_warranties, include_amounts, include_notes, created_at, expires_at
		)
		SELECT id, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?
		FROM cars WHERE id = ? AND user_id = ? AND archived_at IS NULL
		RETURNING id`,
		ownerID, digest[:], flagInt(scope.IncludeServiceHistory), flagInt(scope.IncludeMaintenancePlan),
		flagInt(scope.IncludeParts), flagInt(scope.IncludeWarranties), flagInt(scope.IncludeAmounts),
		flagInt(scope.IncludeNotes), createdAt, expiresAt, carID, ownerID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return TransferOfferCreated{}, ErrNotFound
	}
	if err != nil {
		return TransferOfferCreated{}, err
	}
	if err = tx.Commit(); err != nil {
		return TransferOfferCreated{}, err
	}
	record := transferOfferRecord{
		id: id, carID: carID, sellerID: ownerID, status: "active", scope: scope,
		createdAt: createdAt, expiresAt: expiresAt,
	}
	return TransferOfferCreated{TransferOffer: transferOfferView(record, time.Now().Unix()), Token: token}, nil
}

func (s *SharingRepo) TransferOffers(ctx context.Context, ownerID domain.UserID, carID domain.CarID) ([]TransferOffer, error) {
	if err := s.checkTransferOwner(ctx, ownerID, carID); err != nil {
		return nil, err
	}
	rows, err := s.DB.QueryContext(ctx, `
		SELECT `+transferOfferSelectColumns()+`
		FROM car_transfer_offers o JOIN cars c ON c.id = o.car_id
		WHERE o.car_id = ? AND o.seller_user_id = ?
		ORDER BY o.id DESC`, carID, ownerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	now := time.Now().Unix()
	offers := make([]TransferOffer, 0)
	for rows.Next() {
		record, err := scanTransferOfferRow(rows.Scan)
		if err != nil {
			return nil, err
		}
		offers = append(offers, transferOfferView(record, now))
	}
	return offers, rows.Err()
}

func (s *SharingRepo) RevokeTransferOffer(ctx context.Context, ownerID domain.UserID, carID domain.CarID, offerID int64) error {
	if err := s.checkTransferOwner(ctx, ownerID, carID); err != nil {
		return err
	}
	result, err := s.DB.ExecContext(ctx, `
		UPDATE car_transfer_offers SET status = 'revoked', revoked_at = ?
		WHERE id = ? AND car_id = ? AND seller_user_id = ? AND status = 'active' AND expires_at > ?`,
		domain.Timestamp(), offerID, carID, ownerID, time.Now().Unix())
	if err != nil {
		return err
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *SharingRepo) TransferOfferPreview(ctx context.Context, token string) (TransferOfferPreview, error) {
	if len(token) != transferOfferTokenLen {
		return TransferOfferPreview{}, ErrNotFound
	}
	digest := sha256.Sum256([]byte(token))
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return TransferOfferPreview{}, err
	}
	defer tx.Rollback()
	row := tx.QueryRowContext(ctx, `
		SELECT `+transferOfferSelectColumns()+`
		FROM car_transfer_offers o JOIN cars c ON c.id = o.car_id
		WHERE o.token_hash = ? AND o.status = 'active' AND o.expires_at > ? AND c.archived_at IS NULL`,
		digest[:], time.Now().Unix())
	offer, err := scanTransferOfferRow(row.Scan)
	if errors.Is(err, sql.ErrNoRows) {
		return TransferOfferPreview{}, ErrNotFound
	}
	if err != nil {
		return TransferOfferPreview{}, err
	}
	redact := redactCarIdentifiers(offer.vin, offer.plate)
	name := redact(offer.name)
	if strings.TrimSpace(name) == "" {
		name = defaultCarName
	}
	transparency, err := historyTransparency(ctx, tx, s.IsPostgres(), offer.carID)
	if err != nil {
		return TransferOfferPreview{}, err
	}
	preview := TransferOfferPreview{
		Car: TransferOfferCar{
			Name: name, Spec: redact(offer.spec), OdometerKm: offer.odometerKm,
			MaskedVIN: maskOfferVIN(offer.vin),
		},
		Scope: offer.scope, Status: "active", CreatedAt: offer.createdAt,
		ExpiresAt: offerTime(offer.expiresAt), TransparencyIndex: transparency,
	}
	// Work amounts are copied only together with the service history.
	if offer.scope.IncludeAmounts && offer.scope.IncludeServiceHistory {
		var total int64
		if err = tx.QueryRowContext(ctx, `
			SELECT COALESCE(SUM(sl.amount_kopecks), 0) FROM service_logs sl
			WHERE sl.car_id = ?1 AND `+technicalServiceLog(s.IsPostgres()), offer.carID).Scan(&total); err != nil {
			return TransferOfferPreview{}, err
		}
		amount := domain.Kopecks(total)
		preview.TotalAmountKopecks = &amount
	}
	if err = tx.Commit(); err != nil {
		return TransferOfferPreview{}, err
	}
	return preview, nil
}

func transferOfferCarOption(ctx context.Context, db rowQuerier, carID domain.CarID, buyerID domain.UserID) (domain.CarOption, error) {
	var car domain.CarOption
	var archived sql.NullString
	err := db.QueryRowContext(ctx, `
		SELECT id, name, currency, archived_at FROM cars
		WHERE id = ? AND user_id = ? AND archived_at IS NULL`, carID, buyerID).Scan(&car.ID, &car.Name, &car.Currency, &archived)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.CarOption{}, ErrTransferOfferUnavailable
	}
	if err != nil {
		return domain.CarOption{}, err
	}
	car.AccessRole = domain.RoleOwner
	car.OwnerUserID = buyerID
	car.WritesAllowed = true
	return car, nil
}

func (s *SharingRepo) acceptedTransferOfferReplay(ctx context.Context, buyerID domain.UserID, token string) (domain.CarOption, error) {
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return domain.CarOption{}, err
	}
	defer tx.Rollback()
	offer, err := loadTransferOfferByToken(ctx, tx, token)
	if err != nil {
		return domain.CarOption{}, err
	}
	if offer.status == "accepted" && offer.buyerID.Valid && domain.UserID(offer.buyerID.Int64) == buyerID && offer.acceptedCarID.Valid {
		car, err := transferOfferCarOption(ctx, tx, domain.CarID(offer.acceptedCarID.Int64), buyerID)
		if err != nil {
			return domain.CarOption{}, err
		}
		return car, tx.Commit()
	}
	return domain.CarOption{}, ErrTransferOfferUnavailable
}

func (s *SharingRepo) AcceptTransferOffer(ctx context.Context, buyerID domain.UserID, token string) (domain.CarOption, error) {
	if buyerID <= 0 || len(token) != transferOfferTokenLen {
		return domain.CarOption{}, ErrNotFound
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.CarOption{}, err
	}
	defer tx.Rollback()
	digest := sha256.Sum256([]byte(token))
	var offerCarID domain.CarID
	err = tx.QueryRowContext(ctx, `SELECT car_id FROM car_transfer_offers WHERE token_hash = ?`, digest[:]).Scan(&offerCarID)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.CarOption{}, ErrNotFound
	}
	if err != nil {
		return domain.CarOption{}, err
	}
	// Serialize all acceptance work per source car before reading the offer or
	// revoking sibling offers, so two tokens for one car share one lock order.
	if err = s.lockCarForWrite(ctx, tx, offerCarID); err != nil {
		return domain.CarOption{}, err
	}
	offer, err := loadTransferOfferByToken(ctx, tx, token)
	if err != nil {
		return domain.CarOption{}, err
	}
	if offer.status == "accepted" {
		if offer.buyerID.Valid && domain.UserID(offer.buyerID.Int64) == buyerID && offer.acceptedCarID.Valid {
			car, err := transferOfferCarOption(ctx, tx, domain.CarID(offer.acceptedCarID.Int64), buyerID)
			if err != nil {
				return domain.CarOption{}, err
			}
			return car, tx.Commit()
		}
		return domain.CarOption{}, ErrTransferOfferUnavailable
	}
	nowUnix := time.Now().Unix()
	if offer.status != "active" || offer.expiresAt <= nowUnix || offer.archivedAt.Valid {
		return domain.CarOption{}, ErrTransferOfferUnavailable
	}
	if offer.sellerID == buyerID {
		return domain.CarOption{}, ErrCarForbidden
	}
	seller, err := s.queryUser(ctx, tx, offer.sellerID)
	if err != nil {
		return domain.CarOption{}, err
	}
	if !seller.Access.AllowsWrite() {
		return domain.CarOption{}, domain.ErrAccessReadOnly
	}
	buyer, err := s.queryUser(ctx, tx, buyerID)
	if err != nil {
		return domain.CarOption{}, err
	}
	if !buyer.Access.AllowsWrite() {
		now := domain.Timestamp()
		err = tx.QueryRowContext(ctx, `
			UPDATE users SET history_guest_at = ?, updated_at = ?
			WHERE id = ? AND has_joined_channel = 0 RETURNING id`, now, now, buyerID).Scan(&buyerID)
		if errors.Is(err, sql.ErrNoRows) {
			return domain.CarOption{}, domain.ErrAccessReadOnly
		}
		if err != nil {
			return domain.CarOption{}, err
		}
		buyer.CarLimit = domain.GuestCarLimit
	}
	acceptedAt := domain.Timestamp()
	result, err := tx.ExecContext(ctx, `
		UPDATE car_transfer_offers SET status = 'accepted', buyer_user_id = ?, accepted_at = ?
		WHERE id = ? AND status = 'active' AND expires_at > ? AND buyer_user_id IS NULL`,
		buyerID, acceptedAt, offer.id, nowUnix)
	if err != nil {
		return domain.CarOption{}, err
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return domain.CarOption{}, err
	}
	if affected == 0 {
		_ = tx.Rollback()
		return s.acceptedTransferOfferReplay(ctx, buyerID, token)
	}
	redact := redactCarIdentifiers(offer.vin, offer.plate)
	src := historyVehicle{id: offer.carID, owner: offer.sellerID, redact: redact}
	src.name = redact(offer.name)
	if strings.TrimSpace(src.name) == "" {
		src.name = defaultCarName
	}
	src.spec = redact(offer.spec)
	car, err := src.copyOffer(ctx, tx, s.IsPostgres(), buyer, offer.scope)
	if err != nil {
		return domain.CarOption{}, err
	}
	car, err = transferOfferCarOption(ctx, tx, car.ID, buyerID)
	if err != nil {
		return domain.CarOption{}, err
	}
	if err = syncCover(ctx, tx, s.covers, car.ID, nil); err != nil {
		return domain.CarOption{}, err
	}
	if _, err = tx.ExecContext(ctx, `UPDATE car_transfer_offers SET accepted_car_id = ? WHERE id = ?`, car.ID, offer.id); err != nil {
		return domain.CarOption{}, err
	}
	if _, err = tx.ExecContext(ctx, `
		UPDATE car_transfer_offers SET status = 'revoked', revoked_at = ?
		WHERE car_id = ? AND id <> ? AND status = 'active'`, acceptedAt, offer.carID, offer.id); err != nil {
		return domain.CarOption{}, err
	}
	result, err = tx.ExecContext(ctx, `
		UPDATE cars SET archived_at = ?, updated_at = ?
		WHERE id = ? AND user_id = ? AND archived_at IS NULL`, acceptedAt, acceptedAt, offer.carID, offer.sellerID)
	if err = checkDeleted(result, err); err != nil {
		return domain.CarOption{}, err
	}
	if err = deleteInboundEmailDataTx(ctx, tx, offer.carID); err != nil {
		return domain.CarOption{}, err
	}
	if err = tx.Commit(); err != nil {
		return domain.CarOption{}, err
	}
	return car, nil
}

func (src historyVehicle) copyOffer(ctx context.Context, tx *sql.Tx, pg bool, buyer domain.User, scope TransferOfferScope) (domain.CarOption, error) {
	car, err := src.destination(ctx, tx, buyer)
	if err != nil {
		return car, err
	}
	if scope.IncludeAmounts {
		var currency string
		if err = tx.QueryRowContext(ctx, `SELECT currency FROM cars WHERE id = ?`, src.id).Scan(&currency); err != nil {
			return car, err
		}
		if _, err = tx.ExecContext(ctx, `UPDATE cars SET currency = ? WHERE id = ?`, currency, car.ID); err != nil {
			return car, err
		}
		car.Currency = currency
	}
	var items map[int64]int64
	if scope.IncludeMaintenancePlan {
		items, err = src.copyOfferMaintenance(ctx, tx, car.ID, scope.IncludeNotes, scope.IncludeAmounts)
		if err != nil {
			return car, err
		}
	}
	if !scope.IncludeServiceHistory {
		return car, nil
	}
	logs, err := src.copyOfferLogs(ctx, tx, pg, car.ID, items, scope.IncludeNotes, scope.IncludeAmounts)
	if err != nil {
		return car, err
	}
	if scope.IncludeWarranties {
		if err = src.copyOfferWarranties(ctx, tx, car.ID, logs); err != nil {
			return car, err
		}
	}
	if scope.IncludeParts {
		if err = src.copyParts(ctx, tx, car.ID, logs); err != nil {
			return car, err
		}
	}
	return car, src.copyReadings(ctx, tx, car.ID, logs)
}

func (src historyVehicle) copyOfferMaintenance(ctx context.Context, tx *sql.Tx, dest domain.CarID, includeNotes, includeAmounts bool) (map[int64]int64, error) {
	type sourceRow struct {
		id    int64
		title string
	}
	rows, err := queryItems(ctx, tx, func(scanner scanner) (sourceRow, error) {
		var row sourceRow
		err := scanner.Scan(&row.id, &row.title)
		return row, err
	}, `SELECT id, title FROM maintenance_items WHERE car_id = ? AND kind = 'service' ORDER BY id`, src.id)
	if err != nil {
		return nil, err
	}
	notes, amount := "''", "NULL"
	if includeNotes {
		notes = "notes"
	}
	if includeAmounts {
		amount = "expected_amount_kopecks"
	}
	ids := make(map[int64]int64, len(rows))
	for _, row := range rows {
		var newID int64
		err := tx.QueryRowContext(ctx, `
			INSERT INTO maintenance_items (car_id, kind, title, notes, interval_months, interval_km,
				last_done_date, last_done_odometer_km, due_date, due_odometer_km,
				remind_days_before, remind_km_before, service_zones, created_at, updated_at, expected_amount_kopecks)
			SELECT ?, kind, ?, `+notes+`, interval_months, interval_km,
				last_done_date, last_done_odometer_km, due_date, due_odometer_km,
				remind_days_before, remind_km_before, service_zones, created_at, updated_at, `+amount+`
			FROM maintenance_items WHERE car_id = ? AND id = ? RETURNING id`,
			dest, src.redact(row.title), src.id, row.id).Scan(&newID)
		if err != nil {
			return nil, err
		}
		ids[row.id] = newID
	}
	return ids, nil
}

func (src historyVehicle) copyOfferLogs(ctx context.Context, tx *sql.Tx, pg bool, dest domain.CarID, items map[int64]int64, includeNotes, includeAmounts bool) (map[int64]int64, error) {
	type sourceRow struct {
		id, item int64
		title    string
	}
	rows, err := queryItems(ctx, tx, func(scanner scanner) (sourceRow, error) {
		var row sourceRow
		err := scanner.Scan(&row.id, &row.title, &row.item)
		return row, err
	}, `
		SELECT sl.id, sl.title, COALESCE(sl.maintenance_item_id, 0) FROM service_logs sl
		WHERE sl.car_id = ?1 AND `+technicalServiceLog(pg)+` ORDER BY sl.id`, src.id)
	if err != nil {
		return nil, err
	}
	comment, amount := "''", "NULL"
	if includeNotes {
		comment = "comment"
	}
	if includeAmounts {
		amount = "amount_kopecks"
	}
	ids := make(map[int64]int64, len(rows))
	ctx = withImportWebhooks(ctx)
	for _, row := range rows {
		var newID int64
		err := tx.QueryRowContext(ctx, `
			INSERT INTO service_logs (car_id, kind, title, done_date, odometer_km,
				maintenance_item_id, service_zones, comment, amount_kopecks, created_at, updated_at)
			SELECT ?, kind, ?, done_date, odometer_km, NULLIF(?, 0), service_zones, `+comment+`, `+amount+`, created_at, updated_at
			FROM service_logs WHERE car_id = ? AND id = ? RETURNING id`,
			dest, src.redact(row.title), items[row.item], src.id, row.id).Scan(&newID)
		if err != nil {
			return nil, err
		}
		if err := enqueueRecordWebhook(ctx, tx, dest, domain.WebhookEventServiceCompleted, newID); err != nil {
			return nil, err
		}
		ids[row.id] = newID
	}
	return ids, nil
}

func (src historyVehicle) copyOfferWarranties(ctx context.Context, tx *sql.Tx, dest domain.CarID, logs map[int64]int64) error {
	type sourceRow struct {
		id, title, startDate string
		logID                int64
		months               int64
		startKm, distanceKm  *int64
	}
	rows, err := queryItems(ctx, tx, func(scanner scanner) (sourceRow, error) {
		var row sourceRow
		err := scanner.Scan(&row.id, &row.title, &row.logID, &row.startDate, &row.months, &row.startKm, &row.distanceKm)
		return row, err
	}, `
		SELECT id, title, service_log_id, start_date, months, start_km, distance_km
		FROM warranties WHERE car_id = ? AND service_log_id IS NOT NULL ORDER BY id`, src.id)
	if err != nil {
		return err
	}
	for _, row := range rows {
		if logs[row.logID] == 0 {
			continue
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO warranties (car_id, id, service_log_id, expense_id, title, start_date, months, start_km, distance_km)
			VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
			dest, newRecordUUID(), logs[row.logID], src.redact(row.title), row.startDate, row.months, row.startKm, row.distanceKm); err != nil {
			return err
		}
	}
	return nil
}
