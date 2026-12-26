package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"checkin/server/internal/domain"
)

const StoLinkMaxDays = 30

// StoLinkInput is an explicit allow-list. The public page never falls back to
// "all records": only these IDs can appear in the workshop link.
type StoLinkInput struct {
	SymptomIDs    []int64  `json:"symptomIds"`
	RepairIDs     []int64  `json:"repairIds"`
	RetrofitIDs   []int64  `json:"retrofitIds"`
	PartIDs       []string `json:"partIds"`
	ExpiresInDays int      `json:"expiresInDays"`
}

type StoLink struct {
	Token     string `json:"-"`
	ExpiresAt string `json:"expiresAt"`
}

type StoLinkState struct {
	Active    bool    `json:"active"`
	ExpiresAt *string `json:"expiresAt,omitempty"`
}

type StoSelection struct {
	SymptomIDs  []int64  `json:"symptomIds"`
	RepairIDs   []int64  `json:"repairIds"`
	RetrofitIDs []int64  `json:"retrofitIds"`
	PartIDs     []string `json:"partIds"`
}

// StoDossier is the only projection sent to an unauthenticated workshop page.
// It deliberately has no prices, comments, expenses, files, or private links.
type StoDossier struct {
	Name       string
	Spec       string
	BodyCode   string
	MaskedVIN  string
	OdometerKm int64
	ExpiresAt  string
	Symptoms   []StoDossierSymptom
	Repairs    []StoDossierRepair
	Retrofits  []StoDossierRetrofit
	Parts      []StoDossierPart
}

type StoDossierSymptom struct {
	ID          int64
	Date        string
	OdometerKm  *int64
	Note        string
	ContentType string
}

type StoDossierRetrofit struct {
	Title  string
	Status string
	Items  []StoDossierRetrofitItem
}

type StoDossierRetrofitItem struct {
	Kind  string
	Title string
	SKU   string
	Done  bool
}

type StoDossierRepair struct {
	Kind       domain.ServiceLogKind
	Title      string
	DoneDate   string
	OdometerKm *int64
	Parts      []DossierPart
}

type StoDossierPart struct {
	Zone         domain.ServiceZone
	Name         string
	Side         string
	Axle         string
	Manufacturer string
	SKU          string
}

func normalizeStoLinkInput(input *StoLinkInput) error {
	if input.ExpiresInDays < 1 || input.ExpiresInDays > StoLinkMaxDays {
		return &domain.ValidationError{Field: "expiresInDays", Message: "Выберите срок действия ссылки от 1 до 30 дней."}
	}
	emptyInts := []int64{}
	if input.SymptomIDs == nil {
		input.SymptomIDs = emptyInts
	}
	if input.RepairIDs == nil {
		input.RepairIDs = emptyInts
	}
	if input.RetrofitIDs == nil {
		input.RetrofitIDs = emptyInts
	}
	if input.PartIDs == nil {
		input.PartIDs = []string{}
	}
	for _, list := range []struct {
		field string
		ids   []int64
	}{
		{"symptomIds", input.SymptomIDs},
		{"repairIds", input.RepairIDs},
		{"retrofitIds", input.RetrofitIDs},
	} {
		if len(list.ids) > 100 {
			return &domain.ValidationError{Field: list.field, Message: "Можно выбрать не больше 100 записей."}
		}
		seen := make(map[int64]bool, len(list.ids))
		for _, id := range list.ids {
			if id <= 0 || seen[id] {
				return &domain.ValidationError{Field: list.field, Message: "Выберите записи без повторов."}
			}
			seen[id] = true
		}
	}
	if len(input.PartIDs) > 100 {
		return &domain.ValidationError{Field: "partIds", Message: "Можно выбрать не больше 100 деталей."}
	}
	seenParts := make(map[string]bool, len(input.PartIDs))
	for _, id := range input.PartIDs {
		if !partID.MatchString(id) || seenParts[id] {
			return &domain.ValidationError{Field: "partIds", Message: "Выберите детали без повторов."}
		}
		seenParts[id] = true
	}
	if len(input.SymptomIDs)+len(input.RepairIDs)+len(input.RetrofitIDs)+len(input.PartIDs) == 0 {
		return &domain.ValidationError{Field: "selection", Message: "Выберите хотя бы одну запись для мастера."}
	}
	return nil
}

func jsonIDList[T any](ids []T) string {
	if ids == nil {
		return "[]"
	}
	raw, _ := json.Marshal(ids)
	return string(raw)
}

func validateStoList(ctx context.Context, tx *sql.Tx, carID domain.CarID, field, query string, idsJSON string, want int) error {
	if want == 0 {
		return nil
	}
	var got int
	if err := tx.QueryRowContext(ctx, query, carID, idsJSON).Scan(&got); err != nil {
		return err
	}
	if got != want {
		return &domain.ValidationError{Field: field, Message: "Одна из записей больше недоступна. Обновите список и попробуйте снова."}
	}
	return nil
}

func validateStoSelection(ctx context.Context, tx *sql.Tx, pg bool, carID domain.CarID, input StoLinkInput) error {
	checks := []struct {
		field string
		ids   []int64
		query string
	}{
		{"symptomIds", input.SymptomIDs, `SELECT COUNT(*) FROM symptoms WHERE car_id = ? AND id IN (` + sqlJSONInInts(pg, "?") + `)`},
		{"repairIds", input.RepairIDs, `SELECT COUNT(*) FROM service_logs WHERE car_id = ? AND kind IN ('service', 'repair') AND id IN (` + sqlJSONInInts(pg, "?") + `)`},
		{"retrofitIds", input.RetrofitIDs, `SELECT COUNT(*) FROM retrofit_projects WHERE car_id = ? AND id IN (` + sqlJSONInInts(pg, "?") + `)`},
	}
	for _, check := range checks {
		if err := validateStoList(ctx, tx, carID, check.field, check.query, jsonIDList(check.ids), len(check.ids)); err != nil {
			return err
		}
	}
	if err := validateStoList(ctx, tx, carID, "partIds",
		`SELECT COUNT(*) FROM part_candidates WHERE car_id = ? AND id IN (`+sqlJSONInTexts(pg, "?")+`)`,
		jsonIDList(input.PartIDs), len(input.PartIDs)); err != nil {
		return err
	}
	return nil
}

func (s *DossierRepo) StoLinkState(ctx context.Context) (StoLinkState, error) {
	if err := s.requireOwner(ctx); err != nil {
		return StoLinkState{}, err
	}
	var expiresAt int64
	err := s.DB.QueryRowContext(ctx, `
		SELECT expires_at FROM sto_shares
		WHERE car_id = (SELECT id FROM cars WHERE id = ? AND user_id = ?)`, s.scope.CarID, s.scope.UserID).Scan(&expiresAt)
	if errors.Is(err, sql.ErrNoRows) {
		return StoLinkState{}, nil
	}
	if err != nil {
		return StoLinkState{}, err
	}
	if expiresAt <= time.Now().Unix() {
		return StoLinkState{}, nil
	}
	iso := time.Unix(expiresAt, 0).UTC().Format(time.RFC3339)
	return StoLinkState{Active: true, ExpiresAt: &iso}, nil
}

func (s *DossierRepo) CreateStoLink(ctx context.Context, input StoLinkInput) (StoLink, error) {
	if err := s.requireOwner(ctx); err != nil {
		return StoLink{}, err
	}
	if err := normalizeStoLinkInput(&input); err != nil {
		return StoLink{}, err
	}
	token, err := newShareToken()
	if err != nil {
		return StoLink{}, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return StoLink{}, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return StoLink{}, err
	}
	if err := validateStoSelection(ctx, tx, s.isPG(), s.scope.CarID, input); err != nil {
		return StoLink{}, err
	}
	selection, err := json.Marshal(StoSelection{
		SymptomIDs: input.SymptomIDs, RepairIDs: input.RepairIDs,
		RetrofitIDs: input.RetrofitIDs, PartIDs: input.PartIDs,
	})
	if err != nil {
		return StoLink{}, err
	}
	digest := sha256.Sum256([]byte(token))
	now := time.Now()
	expiresAt := now.Add(time.Duration(input.ExpiresInDays) * 24 * time.Hour)
	result, err := tx.ExecContext(ctx, `
		INSERT INTO sto_shares (car_id, digest, selection, created_at, expires_at)
		SELECT id, ?, ?, ?, ? FROM cars WHERE id = ? AND user_id = ? AND archived_at IS NULL
		ON CONFLICT (car_id) DO UPDATE SET digest = excluded.digest, selection = excluded.selection,
			created_at = excluded.created_at, expires_at = excluded.expires_at`,
		digest[:], string(selection), now.Unix(), expiresAt.Unix(), s.scope.CarID, s.scope.UserID)
	if err = checkDeleted(result, err); err != nil {
		if errors.Is(err, ErrNotFound) {
			return StoLink{}, ErrNotFound
		}
		return StoLink{}, err
	}
	if err := tx.Commit(); err != nil {
		return StoLink{}, err
	}
	return StoLink{Token: token, ExpiresAt: expiresAt.UTC().Format(time.RFC3339)}, nil
}

func (s *DossierRepo) RevokeStoLink(ctx context.Context) error {
	if err := s.requireOwner(ctx); err != nil {
		return err
	}
	_, err := s.DB.ExecContext(ctx, `
		DELETE FROM sto_shares WHERE car_id = (SELECT id FROM cars WHERE id = ? AND user_id = ?)`,
		s.scope.CarID, s.scope.UserID)
	return err
}

func stoShareDigest(token string) ([]byte, error) {
	if len(token) != 43 {
		return nil, ErrNotFound
	}
	digest := sha256.Sum256([]byte(token))
	return digest[:], nil
}

func (s *SharingRepo) StoDossier(ctx context.Context, token string) (StoDossier, error) {
	digest, err := stoShareDigest(token)
	if err != nil {
		return StoDossier{}, err
	}
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return StoDossier{}, err
	}
	defer tx.Rollback()
	var d StoDossier
	var carID domain.CarID
	var vin, plate, selectionRaw string
	var expiresAt int64
	err = tx.QueryRowContext(ctx, `
		SELECT c.id, c.name, c.spec, c.body_code, c.vin, c.plate, c.odometer_km,
		       ss.selection, ss.expires_at
		FROM sto_shares ss JOIN cars c ON c.id = ss.car_id
		WHERE ss.digest = ? AND ss.expires_at > ? AND c.archived_at IS NULL`, digest, time.Now().Unix()).
		Scan(&carID, &d.Name, &d.Spec, &d.BodyCode, &vin, &plate, &d.OdometerKm, &selectionRaw, &expiresAt)
	if errors.Is(err, sql.ErrNoRows) {
		return StoDossier{}, ErrNotFound
	}
	if err != nil {
		return StoDossier{}, err
	}
	var selection StoSelection
	if err := json.Unmarshal([]byte(selectionRaw), &selection); err != nil {
		return StoDossier{}, fmt.Errorf("decode workshop selection: %w", err)
	}
	if len(vin) == 17 {
		d.MaskedVIN = vin[:3] + "••••••••••" + vin[13:]
	}
	redact := redactCarIdentifiers(vin, plate)
	d.Name, d.Spec = redact(d.Name), redact(d.Spec)
	d.ExpiresAt = time.Unix(expiresAt, 0).In(time.Local).Format(time.DateOnly)

	d.Symptoms = []StoDossierSymptom{}
	rows, err := tx.QueryContext(ctx, `
		SELECT id, recorded_date, odometer_km, note, COALESCE(content_type, '')
		FROM symptoms
		WHERE car_id = ? AND id IN (`+sqlJSONInInts(s.IsPostgres(), "?")+`)
		ORDER BY recorded_date DESC, id DESC`, carID, jsonIDList(selection.SymptomIDs))
	if err != nil {
		return StoDossier{}, err
	}
	for rows.Next() {
		var entry StoDossierSymptom
		if err := rows.Scan(&entry.ID, &entry.Date, &entry.OdometerKm, &entry.Note, &entry.ContentType); err != nil {
			rows.Close()
			return StoDossier{}, err
		}
		entry.Note = redact(entry.Note)
		d.Symptoms = append(d.Symptoms, entry)
	}
	if err := rows.Close(); err != nil {
		return StoDossier{}, err
	}
	if err := rows.Err(); err != nil {
		return StoDossier{}, err
	}

	d.Repairs = []StoDossierRepair{}
	repairIndex := make(map[int64]int)
	rows, err = tx.QueryContext(ctx, `
		SELECT id, kind, title, done_date, odometer_km
		FROM service_logs
		WHERE car_id = ? AND kind IN ('service', 'repair')
		  AND id IN (`+sqlJSONInInts(s.IsPostgres(), "?")+`)
		ORDER BY done_date DESC, id DESC`, carID, jsonIDList(selection.RepairIDs))
	if err != nil {
		return StoDossier{}, err
	}
	for rows.Next() {
		var repair StoDossierRepair
		var id int64
		if err := rows.Scan(&id, &repair.Kind, &repair.Title, &repair.DoneDate, &repair.OdometerKm); err != nil {
			rows.Close()
			return StoDossier{}, err
		}
		repair.Title = redact(repair.Title)
		repair.Parts = []DossierPart{}
		repairIndex[id] = len(d.Repairs)
		d.Repairs = append(d.Repairs, repair)
	}
	if err := rows.Close(); err != nil {
		return StoDossier{}, err
	}
	if err := rows.Err(); err != nil {
		return StoDossier{}, err
	}
	if len(repairIndex) > 0 {
		rows, err = tx.QueryContext(ctx, `
			SELECT p.service_log_id, p.name, p.sku, p.manufacturer
			FROM installed_parts p
			JOIN service_logs sl ON sl.car_id = p.car_id AND sl.id = p.service_log_id
			WHERE p.car_id = ? AND sl.kind IN ('service', 'repair')
			  AND p.service_log_id IN (`+sqlJSONInInts(s.IsPostgres(), "?")+`)
			ORDER BY p.service_log_id, p.name_key, p.id`, carID, jsonIDList(selection.RepairIDs))
		if err != nil {
			return StoDossier{}, err
		}
		for rows.Next() {
			var logID int64
			var part DossierPart
			if err := rows.Scan(&logID, &part.Name, &part.SKU, &part.Manufacturer); err != nil {
				rows.Close()
				return StoDossier{}, err
			}
			idx, ok := repairIndex[logID]
			if !ok {
				continue
			}
			part.Name, part.SKU, part.Manufacturer = redact(part.Name), redact(part.SKU), redact(part.Manufacturer)
			d.Repairs[idx].Parts = append(d.Repairs[idx].Parts, part)
		}
		if err := rows.Close(); err != nil {
			return StoDossier{}, err
		}
		if err := rows.Err(); err != nil {
			return StoDossier{}, err
		}
	}

	d.Retrofits = []StoDossierRetrofit{}
	rows, err = tx.QueryContext(ctx, `
		SELECT title, status, items FROM retrofit_projects
		WHERE car_id = ? AND id IN (`+sqlJSONInInts(s.IsPostgres(), "?")+`)
		ORDER BY id DESC`, carID, jsonIDList(selection.RetrofitIDs))
	if err != nil {
		return StoDossier{}, err
	}
	for rows.Next() {
		var retrofit StoDossierRetrofit
		var rawItems []byte
		if err := rows.Scan(&retrofit.Title, &retrofit.Status, &rawItems); err != nil {
			rows.Close()
			return StoDossier{}, err
		}
		var items []RetrofitItem
		if err := json.Unmarshal(rawItems, &items); err != nil {
			rows.Close()
			return StoDossier{}, err
		}
		retrofit.Title = redact(retrofit.Title)
		retrofit.Items = make([]StoDossierRetrofitItem, 0, len(items))
		for _, item := range items {
			retrofit.Items = append(retrofit.Items, StoDossierRetrofitItem{
				Kind: item.Kind, Title: redact(item.Title), SKU: redact(item.SKU), Done: item.Done,
			})
		}
		d.Retrofits = append(d.Retrofits, retrofit)
	}
	if err := rows.Close(); err != nil {
		return StoDossier{}, err
	}
	if err := rows.Err(); err != nil {
		return StoDossier{}, err
	}

	d.Parts = []StoDossierPart{}
	rows, err = tx.QueryContext(ctx, `
		SELECT zone, name, side, axle, manufacturer, sku FROM part_candidates
		WHERE car_id = ? AND id IN (`+sqlJSONInTexts(s.IsPostgres(), "?")+`)
		ORDER BY saved_at DESC, id`, carID, jsonIDList(selection.PartIDs))
	if err != nil {
		return StoDossier{}, err
	}
	for rows.Next() {
		var part StoDossierPart
		if err := rows.Scan(&part.Zone, &part.Name, &part.Side, &part.Axle, &part.Manufacturer, &part.SKU); err != nil {
			rows.Close()
			return StoDossier{}, err
		}
		part.Name, part.Manufacturer, part.SKU = redact(part.Name), redact(part.Manufacturer), redact(part.SKU)
		d.Parts = append(d.Parts, part)
	}
	if err := rows.Close(); err != nil {
		return StoDossier{}, err
	}
	if err := rows.Err(); err != nil {
		return StoDossier{}, err
	}
	return d, tx.Commit()
}

func (s *SharingRepo) StoMedia(ctx context.Context, token string, symptomID int64) (string, string, error) {
	digest, err := stoShareDigest(token)
	if err != nil {
		return "", "", err
	}
	var filePath, contentType string
	err = s.DB.QueryRowContext(ctx, `
		SELECT COALESCE(sym.file_path, ''), COALESCE(sym.content_type, '')
		FROM sto_shares ss
		JOIN cars c ON c.id = ss.car_id
		JOIN symptoms sym ON sym.car_id = c.id AND sym.id = ?
		WHERE ss.digest = ? AND ss.expires_at > ? AND c.archived_at IS NULL
		  AND ? IN (`+sqlJSONPathInInts(s.IsPostgres(), "ss.selection", "symptomIds")+`)`,
		symptomID, digest, time.Now().Unix(), symptomID).Scan(&filePath, &contentType)
	if errors.Is(err, sql.ErrNoRows) || err == nil && (filePath == "" || contentType == "") {
		return "", "", ErrNotFound
	}
	if err != nil {
		return "", "", err
	}
	return filePath, contentType, nil
}
