package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"unicode"

	"checkin/server/internal/domain"
	"checkin/server/internal/pilot"
)

type PilotStore struct {
	car      *CarStore
	partners []pilot.Partner
}

func (s *ClubRepo) Pilot(partners []pilot.Partner) PilotStore {
	return PilotStore{s.owner, partners}
}

// Family members can read the garage, but only its owner talks to partners.
func (s PilotStore) requireOwner(ctx context.Context, tx *sql.Tx) error {
	if s.car.scope.Role == string(domain.RoleEditor) || s.car.scope.ActorID != 0 && s.car.scope.ActorID != s.car.scope.UserID {
		return ErrCarForbidden
	}
	if actor, ok := actorID(ctx); ok && actor != s.car.scope.UserID {
		return ErrCarForbidden
	}
	return s.car.requireActiveCarTx(ctx, tx)
}

func (s PilotStore) activeOffers(r pilot.Request) []pilot.Offer {
	return slices.DeleteFunc(r.Offers, func(o pilot.Offer) bool {
		return slices.Contains(r.Declined, o.Partner.ID) || !slices.ContainsFunc(s.partners, func(p pilot.Partner) bool { return p.ID == o.Partner.ID && p.Kind == o.Partner.Kind })
	})
}

func loadPilot(ctx context.Context, tx *sql.Tx, pg bool, id int64) (pilot.Request, error) {
	r := pilot.Request{ID: id, Offers: []pilot.Offer{}, Options: []pilot.Option{}}
	var draft, booking, report, revision, agreement, declined []byte
	err := tx.QueryRowContext(ctx, `SELECT draft, title, vehicle, state, booking, report, COALESCE(log_id,0),
        revision, agreement, (SELECT `+sqlJSONAgg(pg, "partner_id ORDER BY partner_id")+` FROM pilot_declines WHERE request_id = r.id)
        FROM pilot_requests r WHERE id=?`, id).Scan(&draft, &r.Title, &r.Vehicle, &r.State, &booking, &report, &r.LogID, &revision, &agreement, &declined)
	if errors.Is(err, sql.ErrNoRows) {
		return r, ErrNotFound
	}
	if err != nil {
		return r, err
	}
	for _, field := range []struct {
		raw   []byte
		value any
	}{
		{draft, &r.Draft}, {booking, &r.Booking}, {report, &r.Report},
		{revision, &r.Revision}, {agreement, &r.Agreement}, {declined, &r.Declined},
	} {
		if field.raw != nil {
			if err = json.Unmarshal(field.raw, field.value); err != nil {
				return r, err
			}
		}
	}
	if r.LogID != 0 {
		if err = loadPilotPayments(ctx, tx, &r); err != nil {
			return r, err
		}
	}
	rows, err := tx.QueryContext(ctx, `SELECT id,payload FROM pilot_offers WHERE request_id=? ORDER BY id`, id)
	if err != nil {
		return r, err
	}
	defer rows.Close()
	for rows.Next() {
		var offer pilot.Offer
		var payload []byte
		var offerID int64
		if err = rows.Scan(&offerID, &payload); err != nil {
			return r, err
		}
		if err = json.Unmarshal(payload, &offer); err != nil {
			return r, err
		}
		offer.ID = offerID
		r.Offers = append(r.Offers, offer)
	}
	return r, rows.Err()
}

func (s PilotStore) Requests(ctx context.Context) ([]pilot.Request, error) {
	tx, err := s.car.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if err = s.requireOwner(ctx, tx); err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT id FROM pilot_requests WHERE car_id=? ORDER BY id DESC`, s.car.scope.CarID)
	if err != nil {
		return nil, err
	}
	var ids []int64
	for rows.Next() {
		var id int64
		if err = rows.Scan(&id); err != nil {
			rows.Close()
			return nil, err
		}
		ids = append(ids, id)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	items := make([]pilot.Request, 0, len(ids))
	now := pilot.Now()
	for _, id := range ids {
		r, err := loadPilot(ctx, tx, s.car.isPG(), id)
		if err != nil {
			return nil, err
		}
		if r.State == "open" {
			if err = s.availablePilotOptions(ctx, tx, &r, now); err != nil {
				return nil, err
			}
		}
		items = append(items, r)
	}
	return items, nil
}

func validatePilotDraft(d pilot.Draft, key string) error {
	if strings.TrimSpace(key) == "" {
		return &domain.ValidationError{Field: "Idempotency-Key", Message: "Укажите ключ записи."}
	}
	if err := domain.ValidateIdempotencyKey(key); err != nil {
		return err
	}
	if err := domain.ValidateLength("class", d.Class, 60); err != nil {
		return err
	}
	if err := domain.ValidateLength("note", d.Note, 500); err != nil {
		return err
	}
	if err := domain.ValidateLength("scope", d.Scope, 300); err != nil {
		return err
	}
	if strings.IndexFunc(d.Class, unicode.IsControl) >= 0 || strings.IndexFunc(d.Scope+d.Note, func(c rune) bool { return c != '\n' && c != '\r' && unicode.IsControl(c) }) >= 0 {
		return &domain.ValidationError{Field: "note", Message: "Проверьте класс машины и текст заявки."}
	}
	if len(d.Partners) == 0 {
		return &domain.ValidationError{Field: "partners", Message: "Выберите партнёра."}
	}
	switch d.Kind {
	case "maintenance", "issue":
		if d.SourceID <= 0 {
			return &domain.ValidationError{Field: "sourceId", Message: "Выберите работу или проблему."}
		}
	case "wash", "detailing":
		if d.SourceID != 0 || len(d.Needs) != 0 || strings.TrimSpace(d.Class) == "" {
			return &domain.ValidationError{Field: "class", Message: "Для ухода укажите класс машины без работ и расходников."}
		}
	default:
		return &domain.ValidationError{Field: "kind", Message: "Выберите тип заявки."}
	}
	if d.PassID < 0 || d.PassID > 0 && d.Kind != "wash" {
		return &domain.ValidationError{Field: "passId", Message: "Абонемент доступен только для мойки."}
	}
	if len(d.Needs) > 12 {
		return &domain.ValidationError{Field: "needs", Message: "Добавьте не больше 12 позиций."}
	}
	seen := map[int64]bool{}
	for _, n := range d.Needs {
		if err := domain.ValidateLength("name", n.Name, 120); err != nil {
			return err
		}
		if strings.TrimSpace(n.Name) == "" || strings.IndexFunc(n.Name, unicode.IsControl) >= 0 ||
			n.Unit != "pcs" && n.Unit != "ml" || n.Quantity < 1 || n.Quantity > 9999999 ||
			n.FromStock < 0 || n.FromStock > n.Quantity || n.SupplyID < 0 || (n.FromStock == 0) != (n.SupplyID == 0) || seen[n.SupplyID] {
			return &domain.ValidationError{Field: "needs", Message: "Проверьте названия и количество. Укажите каждую партию только один раз."}
		}
		if n.SupplyID > 0 {
			seen[n.SupplyID] = true
		}
	}
	return nil
}

func (s *carCore) pilotStock(ctx context.Context, tx *sql.Tx, needs []pilot.Need) error {
	for _, n := range needs {
		if n.FromStock == 0 {
			continue
		}
		var valid bool
		err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM supply_balances
            WHERE car_id=? AND id=? AND unit=? AND remaining>=?)`, s.scope.CarID, n.SupplyID, n.Unit, n.FromStock).Scan(&valid)
		if err != nil {
			return err
		}
		if !valid {
			return &domain.ValidationError{Field: "needs", Message: "Проверьте остатки и единицы измерения запасов."}
		}
	}
	return nil
}

func (s *carCore) pilotSource(ctx context.Context, tx *sql.Tx, d pilot.Draft) (title, version string, err error) {
	switch d.Kind {
	case "maintenance":
		item, err := maintenanceByID(ctx, tx, s.scope.CarID, d.SourceID)
		if err != nil {
			return "", "", err
		}
		if item.Kind != domain.MaintenanceService {
			return "", "", pilot.ErrConflict
		}
		return item.Title, item.UpdatedAt, nil
	case "issue":
		issue, version, err := s.pilotIssueWithVersion(ctx, tx, d.SourceID)
		return issue.Title, version, err
	case "wash":
		return "Мойка", "", nil
	default:
		return "Детейлинг", "", nil
	}
}

func (s *carCore) pilotIssueWithVersion(ctx context.Context, tx *sql.Tx, id int64) (domain.CarIssue, string, error) {
	issue, err := issueByID(ctx, tx, s.scope.CarID, id)
	if err != nil {
		return issue, "", err
	}
	if issue.Status != domain.IssueOpen {
		return issue, "", pilot.ErrConflict
	}
	version := issue.UpdatedAt
	if issue.MaintenanceItemID != nil {
		item, err := maintenanceByID(ctx, tx, s.scope.CarID, *issue.MaintenanceItemID)
		if err != nil {
			return issue, "", err
		}
		if item.Kind != domain.MaintenanceService {
			return issue, "", pilot.ErrConflict
		}
		version += "/" + item.UpdatedAt
	}
	return issue, version, nil
}

func (s PilotStore) Create(ctx context.Context, d pilot.Draft, key string) (pilot.Request, bool, error) {
	var r pilot.Request
	if !pilot.ValidRecipients(d, s.partners) {
		return r, false, &domain.ValidationError{Field: "partners", Message: "Выберите доступных партнёров для этой работы."}
	}
	if err := validatePilotDraft(d, key); err != nil {
		return r, false, err
	}
	if d.Needs == nil {
		d.Needs = []pilot.Need{}
	}
	raw, err := json.Marshal(d)
	if err != nil {
		return r, false, err
	}
	tx, err := s.car.DB.BeginTx(ctx, nil)
	if err != nil {
		return r, false, err
	}
	defer tx.Rollback()
	if err = s.requireOwner(ctx, tx); err != nil {
		return r, false, err
	}
	var saved string
	err = tx.QueryRowContext(ctx, `SELECT id,draft FROM pilot_requests WHERE car_id=? AND idempotency_key=?`, s.car.scope.CarID, key).Scan(&r.ID, &saved)
	if err == nil {
		if saved != string(raw) {
			return r, false, ErrIdempotencyConflict
		}
		r, err = loadPilot(ctx, tx, s.car.isPG(), r.ID)
		if err == nil && r.State == "open" {
			err = s.availablePilotOptions(ctx, tx, &r, pilot.Now())
		}
		return r, false, err
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return r, false, err
	}
	// An already submitted request can still be replayed after a pause.
	ready, err := acceptingPartners(ctx, tx, s.partners)
	if err != nil {
		return r, false, err
	}
	if !pilot.ValidRecipients(d, ready) {
		return r, false, &domain.ValidationError{Field: "partners", Message: "Партнёр приостановил приём заявок. Обновите список и выберите исполнителей заново."}
	}
	title, version, err := s.car.pilotSource(ctx, tx, d)
	if err != nil {
		return r, false, err
	}
	if err = s.car.pilotStock(ctx, tx, d.Needs); err != nil {
		return r, false, err
	}
	if d.PassID > 0 {
		if _, err = s.car.pilotPassEnd(ctx, tx, d, true); err != nil {
			return r, false, err
		}
	}
	car, err := queryCar(ctx, tx, s.car.scope.CarID)
	if err != nil {
		return r, false, err
	}
	vehicle := strings.TrimSpace(car.Name + " " + car.Spec)
	// A stale preview must never disclose renamed work or an edited car.
	if d.ExpectedVehicle != "" && d.ExpectedVehicle != vehicle || d.ExpectedTitle != "" && d.ExpectedTitle != title {
		return r, false, pilot.ErrConflict
	}
	err = tx.QueryRowContext(ctx, `INSERT INTO pilot_requests
        (car_id,kind,source_id,source_version,idempotency_key,draft,title,vehicle,state,pass_id)
        VALUES(?,?,?,?,?,?,?,?,'open',NULLIF(?,0)) ON CONFLICT DO NOTHING RETURNING id`,
		s.car.scope.CarID, d.Kind, d.SourceID, version, key, string(raw), title, vehicle, d.PassID).Scan(&r.ID)
	if errors.Is(err, sql.ErrNoRows) {
		return r, false, pilot.ErrConflict
	}
	if err != nil {
		return r, false, err
	}
	r, err = loadPilot(ctx, tx, s.car.isPG(), r.ID)
	if err != nil {
		return r, false, err
	}
	err = tx.Commit()
	return r, err == nil, err
}
