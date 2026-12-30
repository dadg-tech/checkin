package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/georgysavva/scany/v2/sqlscan"

	"checkin/server/internal/app/garage"
	"checkin/server/internal/domain"
	"checkin/server/internal/weather"
)

const defaultCarName = "Мой автомобиль"

var (
	ErrCarLimit        = garage.ErrCarLimit
	ErrCarNotArchived  = errors.New("car must be archived before deletion")
	errBootstrapOwner  = errors.New("OWNER_TELEGRAM_ID is required to claim the legacy garage")
	errInvalidTelegram = errors.New("Telegram ID must be positive")
)

func (s *GarageRepo) EnsureUserWithDefaultCar(ctx context.Context, telegramID int64, displayName string) (domain.User, error) {
	if telegramID <= 0 {
		return domain.User{}, errInvalidTelegram
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.User{}, err
	}
	defer tx.Rollback()

	id, err := s.ensureUser(ctx, tx, telegramID, strings.TrimSpace(displayName))
	if err != nil {
		return domain.User{}, err
	}
	user, err := s.queryUser(ctx, tx, id)
	if err != nil {
		return domain.User{}, err
	}
	return user, tx.Commit()
}

func (s *storeCore) ensureUser(ctx context.Context, tx *sql.Tx, telegramID int64, displayName string) (domain.UserID, error) {
	id, created, err := s.ensureUserRecord(ctx, tx, telegramID, displayName)
	if err != nil || !created {
		return id, err
	}
	now := domain.Timestamp()
	_, err = tx.ExecContext(ctx, `
		INSERT INTO cars (user_id, name, created_at, updated_at, onboarding_state)
		VALUES (?, ?, ?, ?, 'pending')`, id, defaultCarName, now, now)
	return id, err
}

// ensureUserRecord inserts an account without a default car.
// created is true only for the insert that won the telegram id.
func (s *storeCore) ensureUserRecord(ctx context.Context, tx *sql.Tx, telegramID int64, displayName string) (domain.UserID, bool, error) {
	now := domain.Timestamp()
	var id domain.UserID
	err := tx.QueryRowContext(ctx, `
		INSERT INTO users (telegram_id, display_name, created_at, updated_at)
		VALUES (?, ?, ?, ?)
		ON CONFLICT (telegram_id) DO NOTHING
		RETURNING id`, telegramID, displayName, now, now).Scan(&id)
	if err == nil {
		return id, true, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return 0, false, err
	}
	if displayName != "" {
		if _, err := tx.ExecContext(ctx, `
			UPDATE users SET display_name = ?, updated_at = ?
			WHERE telegram_id = ? AND display_name <> ?`, displayName, now, telegramID, displayName); err != nil {
			return 0, false, err
		}
	}
	err = tx.QueryRowContext(ctx, "SELECT id FROM users WHERE telegram_id = ?", telegramID).Scan(&id)
	return id, false, err
}

func (s *GarageRepo) ClaimBootstrapOwner(ctx context.Context, telegramID int64) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var id domain.UserID
	err = tx.QueryRowContext(ctx, `
		SELECT id FROM users
		WHERE telegram_id IS NULL
		  AND NOT EXISTS (SELECT 1 FROM dadg_identities d WHERE d.user_id = users.id)`).Scan(&id)
	if err != nil && strings.Contains(err.Error(), "dadg_identities") {
		err = tx.QueryRowContext(ctx, "SELECT id FROM users WHERE telegram_id IS NULL").Scan(&id)
	}
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if telegramID <= 0 {
		return errBootstrapOwner
	}
	if _, err = tx.ExecContext(ctx, `
		UPDATE users SET telegram_id = ?, updated_at = ? WHERE id = ?`, telegramID, domain.Timestamp(), id); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `
		UPDATE mcp_tokens SET user_id = ?, legacy_owner_id = NULL
		WHERE user_id IS NULL AND legacy_owner_id = ?`, id, telegramID); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `
		UPDATE telegram_chat_state
		SET user_id = ?,
		    active_car_id = (SELECT id FROM cars WHERE user_id = ? AND archived_at IS NULL ORDER BY id LIMIT 1),
		    last_intake_batch_id = (
		        SELECT batches.id FROM telegram_intake_batches AS batches
		        WHERE batches.id = telegram_chat_state.last_intake_batch_id
		          AND batches.chat_id = telegram_chat_state.chat_id
		          AND batches.car_id = (SELECT id FROM cars WHERE user_id = ? AND archived_at IS NULL ORDER BY id LIMIT 1)
		    )
		WHERE user_id IS NULL AND chat_id = ?`, id, id, id, telegramID); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `
		UPDATE telegram_chat_state SET last_intake_batch_id = NULL WHERE user_id IS NULL`); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, "DELETE FROM telegram_chat_state WHERE user_id IS NULL"); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *GarageRepo) User(ctx context.Context, userID domain.UserID) (domain.User, error) {
	return s.queryUser(ctx, s.DB, userID)
}

type userRow struct {
	ID                    int64          `db:"id"`
	TelegramID            int64          `db:"telegram_id"`
	DisplayName           string         `db:"display_name"`
	InterfaceTourVersion  string         `db:"interface_tour_version"`
	ChannelMember         bool           `db:"channel_member"`
	ChannelCheckedAt      sql.NullString `db:"channel_checked_at"`
	Whitelisted           bool           `db:"whitelisted"`
	WhitelistNote         string         `db:"whitelist_note"`
	Invited               bool           `db:"invited"`
	IssuedInvites         int            `db:"issued_invites"`
	DueSoon               bool           `db:"notify_due_soon"`
	Overdue               bool           `db:"notify_overdue"`
	MonthlyReport         bool           `db:"notify_monthly_report"`
	MissedFuel            bool           `db:"notify_missed_fuel"`
	ActiveCarCount        int            `db:"active_car_count"`
	CityCode              string         `db:"city_code"`
	WeatherAlerts         bool           `db:"notify_weather"`
	ClubCity              string         `db:"club_city"`
	WeeklyDigest          bool           `db:"notify_weekly_digest"`
	AIInsights            bool           `db:"notify_ai_insights"`
	Recommendations       bool           `db:"notify_recommendations"`
	MonthlyReportExplicit bool           `db:"notify_monthly_report_explicit"`
}

func (s *storeCore) queryUser(ctx context.Context, db rowQuerier, userID domain.UserID) (domain.User, error) {
	var user domain.User
	var invited bool
	var issued int
	var checkedAt *string
	var clubCity string
	base := `
		SELECT u.id AS id, COALESCE(u.telegram_id, 0) AS telegram_id, u.display_name AS display_name,
		       u.interface_tour_version AS interface_tour_version,
		       u.channel_member AS channel_member, u.channel_checked_at AS channel_checked_at,
		       u.whitelisted AS whitelisted, u.whitelist_note AS whitelist_note,
		       ` + activeGuestSQL + ` AS invited,
		       CASE WHEN u.channel_member <> 0 THEN
		           (SELECT COUNT(*) FROM beta_invites WHERE creator_id = u.id AND request_key <> ?)
		       ELSE 0 END AS issued_invites,
		       u.notify_due_soon AS notify_due_soon, u.notify_overdue AS notify_overdue,
		       u.notify_monthly_report AS notify_monthly_report, u.notify_missed_fuel AS notify_missed_fuel,
		       (SELECT COUNT(*) FROM cars WHERE user_id = u.id AND archived_at IS NULL) AS active_car_count`
	profileColumns := `, COALESCE(u.city_code,'') AS city_code, u.notify_weather AS notify_weather,
		CASE WHEN u.city_code IS NULL THEN COALESCE((
			SELECT b.city FROM bmw_club_consent b JOIN cars c ON c.id=b.car_id
			WHERE c.user_id=u.id AND c.archived_at IS NULL AND trim(b.city)<>''
			ORDER BY b.consented_at DESC, b.car_id LIMIT 1
		),'') ELSE '' END AS club_city`
	type attempt struct{ profile, weekly, ai, rec, monthlyExplicit bool }
	attempts := []attempt{
		{true, true, true, true, true},
		{true, true, true, true, false},
		{true, true, true, false, false},
		{true, true, false, false, false},
		{true, false, false, false, false},
		{false, false, false, false, false},
	}
	apply := func(row userRow, a attempt) {
		user.ID = domain.UserID(row.ID)
		user.TelegramID = row.TelegramID
		user.DisplayName = row.DisplayName
		user.InterfaceTourVersion = row.InterfaceTourVersion
		user.ChannelMember = row.ChannelMember
		checkedAt = nil
		if row.ChannelCheckedAt.Valid {
			value := row.ChannelCheckedAt.String
			checkedAt = &value
		}
		user.Whitelisted = row.Whitelisted
		user.WhitelistNote = row.WhitelistNote
		invited = row.Invited
		issued = row.IssuedInvites
		user.Notifications.DueSoon = row.DueSoon
		user.Notifications.Overdue = row.Overdue
		user.Notifications.MonthlyReport = row.MonthlyReport
		user.Notifications.MissedFuel = row.MissedFuel
		user.ActiveCarCount = row.ActiveCarCount
		if a.profile {
			user.CityCode = row.CityCode
			user.Notifications.WeatherAlerts = row.WeatherAlerts
			clubCity = row.ClubCity
		}
		if a.weekly {
			user.Notifications.WeeklyDigest = row.WeeklyDigest
		}
		if a.ai {
			user.Notifications.AIInsights = row.AIInsights
		}
		if a.rec {
			user.Notifications.Recommendations = row.Recommendations
		}
		if a.monthlyExplicit && !row.MonthlyReportExplicit {
			user.Notifications.MonthlyReport = false
		}
	}
	tryQuery := func(a attempt, identity string) error {
		q := base
		if a.profile {
			q += profileColumns
		}
		if a.weekly {
			q += `, u.notify_weekly_digest AS notify_weekly_digest`
		}
		if a.ai {
			q += `, u.notify_ai_insights AS notify_ai_insights`
		}
		if a.rec {
			q += `, u.notify_recommendations AS notify_recommendations`
		}
		if a.monthlyExplicit {
			q += `, u.notify_monthly_report_explicit AS notify_monthly_report_explicit`
		}
		q += " FROM users u WHERE u.id = ? AND " + identity
		row, err := scanOne[userRow](ctx, db, q, devGuestRequestKey, userID)
		if err != nil {
			return err
		}
		apply(row, a)
		return nil
	}
	var err error
	for _, a := range attempts {
		err = tryQuery(a, "(u.telegram_id IS NOT NULL OR EXISTS (SELECT 1 FROM dadg_identities d WHERE d.user_id = u.id))")
		if err != nil && strings.Contains(err.Error(), "dadg_identities") {
			err = tryQuery(a, "u.telegram_id IS NOT NULL")
		}
		if err == nil {
			break
		}
		// Legacy-schema rollback tests exercise store methods against older versions.
		if !strings.Contains(err.Error(), "column") {
			break
		}
	}
	if err != nil && strings.Contains(err.Error(), "interface_tour_version") {
		legacy := strings.Replace(base, "u.interface_tour_version", "''", 1)
		row, legacyErr := scanOne[userRow](ctx, db, legacy+" FROM users u WHERE u.id = ? AND u.telegram_id IS NOT NULL", devGuestRequestKey, userID)
		if legacyErr == nil {
			apply(row, attempt{})
		}
		err = legacyErr
	}
	user.SuggestedCityCode = weather.MatchCity(clubCity)
	if err != nil {
		return domain.User{}, err
	}
	user.Whitelisted = user.Whitelisted || (user.TelegramID > 0 && s.envWhitelist[user.TelegramID])
	user.Access = domain.ResolveAccess(domain.AccessInput{
		TelegramID: user.TelegramID, OwnerTelegramID: s.ownerTelegramID,
		Whitelisted: user.Whitelisted, ChannelMember: user.ChannelMember,
		HasActiveInvite: invited, CheckedAt: checkedAt,
	})
	user.CarLimit = user.Access.CarLimit()
	if s.billingIssuer != "" && user.Access.AllowsWrite() {
		link, err := queryBillingLink(ctx, db, user.ID, s.billingIssuer)
		if err != nil {
			return domain.User{}, err
		}
		if time.Now().Before(link.ValidUntil) {
			if user.CarLimit != domain.UnlimitedCarLimit {
				user.CarLimit = max(user.CarLimit, link.MaxCars)
			}
			user.PayAnalytics = link.Analytics
		}
	}
	if quota := user.Access.InviteQuota(); quota != nil {
		user.InvitesLeft = new(max(0, *quota-issued))
	}
	return user, nil
}

type notificationSettingsRow struct {
	DueSoon         bool `db:"notify_due_soon"`
	Overdue         bool `db:"notify_overdue"`
	MonthlyReport   bool `db:"monthly_report"`
	MissedFuel      bool `db:"notify_missed_fuel"`
	WeatherAlerts   bool `db:"notify_weather"`
	WeeklyDigest    bool `db:"notify_weekly_digest"`
	AIInsights      bool `db:"notify_ai_insights"`
	Recommendations bool `db:"notify_recommendations"`
}

func (r notificationSettingsRow) toDomain() domain.NotificationSettings {
	return domain.NotificationSettings{
		DueSoon:         r.DueSoon,
		Overdue:         r.Overdue,
		MonthlyReport:   r.MonthlyReport,
		MissedFuel:      r.MissedFuel,
		WeatherAlerts:   r.WeatherAlerts,
		WeeklyDigest:    r.WeeklyDigest,
		AIInsights:      r.AIInsights,
		Recommendations: r.Recommendations,
	}
}

func (s *GarageRepo) UpdateNotifications(ctx context.Context, userID domain.UserID, patch domain.NotificationSettingsPatch) (domain.NotificationSettings, error) {
	row, err := scanOne[notificationSettingsRow](ctx, s.DB, `
		UPDATE users SET notify_due_soon = COALESCE(?, notify_due_soon),
		                 notify_overdue = COALESCE(?, notify_overdue),
		                 notify_monthly_report = COALESCE(?, notify_monthly_report),
		                 notify_monthly_report_explicit = CASE WHEN CAST(? AS INTEGER) IS NULL THEN notify_monthly_report_explicit ELSE 1 END,
		                 notify_weekly_digest = COALESCE(?, notify_weekly_digest),
		                 notify_ai_insights = COALESCE(?, notify_ai_insights),
		                 notify_recommendations = COALESCE(?, notify_recommendations),
                         notify_missed_fuel = COALESCE(?, notify_missed_fuel),
		                 notify_weather = CASE WHEN COALESCE(?, city_code, '') = '' THEN 0
		                                      ELSE COALESCE(?, notify_weather) END,
		                 city_code = COALESCE(?, city_code), updated_at = ?
		WHERE id = ? AND telegram_id IS NOT NULL
		RETURNING notify_due_soon, notify_overdue,
		          CASE WHEN notify_monthly_report_explicit <> 0 THEN notify_monthly_report ELSE 0 END AS monthly_report,
		          notify_missed_fuel, notify_weather, notify_weekly_digest, notify_ai_insights, notify_recommendations`,
		optionalFlagInt(patch.DueSoon), optionalFlagInt(patch.Overdue), optionalFlagInt(patch.MonthlyReport), optionalFlagInt(patch.MonthlyReport), optionalFlagInt(patch.WeeklyDigest), optionalFlagInt(patch.AIInsights), optionalFlagInt(patch.Recommendations), optionalFlagInt(patch.MissedFuel), patch.CityCode, optionalFlagInt(patch.WeatherAlerts), patch.CityCode, domain.Timestamp(), userID)
	if errors.Is(err, ErrNotFound) {
		return domain.NotificationSettings{}, ErrNotFound
	}
	if err != nil {
		return domain.NotificationSettings{}, err
	}
	return row.toDomain(), nil
}

type carOptionRow struct {
	ID            int64   `db:"id"`
	Name          string  `db:"name"`
	Currency      string  `db:"currency"`
	ArchivedAt    *string `db:"archived_at"`
	Pending       bool    `db:"pending"`
	Role          string  `db:"role"`
	OwnerName     string  `db:"owner_name"`
	OwnerID       int64   `db:"owner_id"`
	OwnerTelegram int64   `db:"owner_telegram"`
	Whitelisted   int     `db:"whitelisted"`
	ChannelMember int     `db:"channel_member"`
	Invited       bool    `db:"invited"`
}

func (s *GarageRepo) Cars(ctx context.Context, userID domain.UserID) ([]domain.CarOption, error) {
	actor, err := s.queryUser(ctx, s.DB, userID)
	if err != nil {
		return nil, err
	}
	rows, err := s.DB.QueryContext(ctx, `
		SELECT id, name, currency, archived_at, pending, role, owner_name, owner_id,
		       owner_telegram, whitelisted, channel_member, invited
		FROM (
		    SELECT c.id, c.name, c.currency, c.archived_at,
		           (c.onboarding_state IS NOT DISTINCT FROM 'pending') AS pending,
		           'owner' AS role, '' AS owner_name, c.user_id AS owner_id,
		           0 AS owner_telegram, 0 AS whitelisted, 0 AS channel_member, FALSE AS invited,
		           1 AS own
		    FROM cars c WHERE c.user_id = ?1
		    UNION ALL
		    SELECT c.id, c.name, c.currency, c.archived_at, FALSE,
		           m.role, u.display_name, u.id,
		           u.telegram_id, u.whitelisted, u.channel_member,
		           `+activeGuestSQL+`,
		           0
		    FROM car_members m
		    JOIN users u ON u.id = m.owner_user_id
		    JOIN cars c ON c.user_id = m.owner_user_id AND c.id = m.car_id
		    WHERE m.member_user_id = ?1 AND m.revoked_at IS NULL
		) AS car_rows
		ORDER BY archived_at IS NOT NULL, own DESC, id`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	cars := make([]domain.CarOption, 0)
	scanner := sqlscan.NewRowScanner(rows)
	for rows.Next() {
		var row carOptionRow
		if err = scanner.Scan(&row); err != nil {
			return nil, err
		}
		car := domain.CarOption{
			ID:                domain.CarID(row.ID),
			Name:              row.Name,
			Currency:          row.Currency,
			ArchivedAt:        row.ArchivedAt,
			OnboardingPending: row.Pending,
			AccessRole:        domain.AccessRole(row.Role),
			OwnerDisplayName:  row.OwnerName,
			OwnerUserID:       domain.UserID(row.OwnerID),
		}
		if car.AccessRole == domain.RoleOwner {
			car.OwnerDisplayName = ""
			car.OwnerUserID = userID
			car.WritesAllowed = actor.Access.AllowsWrite()
		} else {
			access := domain.ResolveAccess(domain.AccessInput{
				TelegramID: row.OwnerTelegram, OwnerTelegramID: s.ownerTelegramID,
				Whitelisted: row.Whitelisted == 1 || s.envWhitelist[row.OwnerTelegram], ChannelMember: row.ChannelMember == 1, HasActiveInvite: row.Invited,
			})
			car.WritesAllowed = car.AccessRole != domain.RoleViewer && access.AllowsWrite()
		}
		cars = append(cars, car)
	}
	return cars, rows.Err()
}

func (s *GarageRepo) CreateCar(ctx context.Context, userID domain.UserID, name string) (domain.CarOption, error) {
	return s.CreateCarWithDetails(ctx, userID, domain.CarSetup{CarProfileInput: domain.CarProfileInput{Name: name}})
}

func (s *GarageRepo) CreateCarWithDetails(ctx context.Context, userID domain.UserID, input domain.CarSetup) (domain.CarOption, error) {
	s.RenewDADGPay(ctx, userID)
	return garage.CreateCar(ctx, userID, input, s.insertCar)
}

func (s *GarageRepo) insertCar(ctx context.Context, userID domain.UserID, input domain.CarSetup) (domain.CarOption, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.CarOption{}, err
	}
	defer tx.Rollback()

	car, err := s.createCarTx(ctx, tx, userID, input)
	if err != nil {
		return domain.CarOption{}, err
	}
	return car, tx.Commit()
}

func (s *GarageRepo) MCPCreateCar(ctx context.Context, userID domain.UserID, input domain.CarSetup, key string, grant MCPCarGrant) (domain.CarID, bool, error) {
	if key == "" {
		return 0, false, &domain.ValidationError{Field: "idempotencyKey", Message: "Укажите ключ запроса."}
	}
	input, err := garage.PrepareCar(input)
	if err != nil {
		return 0, false, err
	}
	s.RenewDADGPay(ctx, userID)
	raw, err := json.Marshal(input)
	if err != nil {
		return 0, false, err
	}
	digest := sha256.Sum256(raw)

	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return 0, false, err
	}
	defer tx.Rollback()

	var resultID int64
	var matches bool
	err = tx.QueryRowContext(ctx, `
		SELECT result_id, request_digest = ? FROM mcp_user_action_receipts
		WHERE user_id = ? AND request_key = ?`, digest[:], userID, key).Scan(&resultID, &matches)
	if err == nil {
		if !matches || !grant.Allows(domain.CarID(resultID)) {
			return 0, false, ErrIdempotencyConflict
		}
		return domain.CarID(resultID), false, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return 0, false, err
	}

	car, err := s.createCarTx(ctx, tx, userID, input)
	if err != nil {
		return 0, false, err
	}
	if grant.TokenID != 0 {
		var added domain.CarID
		err = tx.QueryRowContext(ctx, `INSERT INTO mcp_oauth_cars(code_digest,car_id)
			SELECT digest,? FROM mcp_oauth_codes WHERE token_id=? AND user_id=? AND scopes & ? != 0 RETURNING car_id`,
			car.ID, grant.TokenID, userID, MCPManageCars).Scan(&added)
		if errors.Is(err, sql.ErrNoRows) {
			return 0, false, ErrNotFound
		}
		if err != nil {
			return 0, false, err
		}
	}
	if _, err = tx.ExecContext(ctx, `
		INSERT INTO mcp_user_action_receipts (user_id, request_key, request_digest, result_id)
		VALUES (?, ?, ?, ?)`, userID, key, digest[:], car.ID); err != nil {
		return 0, false, err
	}
	if err = tx.Commit(); err != nil {
		return 0, false, err
	}
	return car.ID, true, nil
}

func (s *storeCore) createCarTx(ctx context.Context, tx *sql.Tx, userID domain.UserID, input domain.CarSetup) (domain.CarOption, error) {
	if err := s.lockGarageOwner(ctx, tx, userID); err != nil {
		return domain.CarOption{}, err
	}
	user, err := s.queryUser(ctx, tx, userID)
	if err != nil {
		return domain.CarOption{}, err
	}
	if err := garage.CheckActivation(user); err != nil {
		return domain.CarOption{}, err
	}
	now := domain.Timestamp()
	powertrain := input.Powertrain
	if powertrain == "" {
		powertrain = domain.PowertrainICE
	}
	car := domain.CarOption{Name: input.Name, Currency: domain.LedgerCurrency(input.Currency)}
	if err := tx.QueryRowContext(ctx, `
		INSERT INTO cars (user_id, name, currency, spec, vin, plate, powertrain, battery_capacity_kwh, created_at, updated_at)
		VALUES (?, ?, ?, COALESCE(?, ''), COALESCE(?, ''), COALESCE(?, ''), ?, ?, ?, ?) RETURNING id`,
		userID, car.Name, car.Currency, input.Spec, input.VIN, input.Plate, powertrain, input.BatteryCapacityKwh, now, now).Scan(&car.ID); err != nil {
		return domain.CarOption{}, err
	}
	if err = syncCover(ctx, tx, s.covers, car.ID, explicitCover(input.CoverCatalogID)); err != nil {
		return domain.CarOption{}, err
	}
	car.AccessRole = domain.RoleOwner
	car.OwnerUserID = userID
	car.WritesAllowed = user.Access.AllowsWrite()
	return car, nil
}

func (s *GarageRepo) ArchiveCar(ctx context.Context, userID domain.UserID, carID domain.CarID) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	now := domain.Timestamp()
	result, err := tx.ExecContext(ctx, `
		UPDATE cars
		SET archived_at = COALESCE(archived_at, ?),
		    updated_at = CASE WHEN archived_at IS NULL THEN ? ELSE updated_at END
		WHERE id = ? AND user_id = ?
		  AND EXISTS (SELECT 1 FROM users WHERE id = cars.user_id AND telegram_id IS NOT NULL)`, now, now, carID, userID)
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if count == 0 {
		return ErrNotFound
	}
	// Revoke active transfer links so unarchiving this car never revives a
	// previously shared ownership offer.
	if _, err = tx.ExecContext(ctx, `
		UPDATE car_transfer_offers SET status = 'revoked', revoked_at = ?
		WHERE car_id = ? AND status = 'active'`, now, carID); err != nil {
		return err
	}
	// Revoke the alias and clear outstanding drafts while preserving saved expense provenance.
	if err = archiveInboundEmailDataTx(ctx, tx, carID); err != nil {
		return err
	}
	// Public wrapped links must stop resolving as soon as the car is archived.
	if _, err = tx.ExecContext(ctx, `DELETE FROM annual_wrapped_snapshots WHERE car_id = ?`, carID); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *GarageRepo) UnarchiveCar(ctx context.Context, userID domain.UserID, carID domain.CarID) error {
	s.RenewDADGPay(ctx, userID)
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	if err := s.lockGarageOwner(ctx, tx, userID); err != nil {
		return err
	}
	archivedAt, err := carArchiveTime(ctx, tx, userID, carID)
	if err != nil || archivedAt == nil {
		return err
	}
	user, err := s.queryUser(ctx, tx, userID)
	if err != nil {
		return err
	}
	if err := garage.CheckActivation(user); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `
		UPDATE cars SET archived_at = NULL, updated_at = ? WHERE id = ? AND user_id = ?`,
		domain.Timestamp(), carID, userID); err != nil {
		return err
	}
	return tx.Commit()
}

// Serialize quota checks for the same owner across PostgreSQL connections.
func (s *storeCore) lockGarageOwner(ctx context.Context, tx *sql.Tx, userID domain.UserID) error {
	if !s.IsPostgres() {
		return nil
	}
	var id domain.UserID
	err := tx.QueryRowContext(ctx, "SELECT id FROM users WHERE id = ? FOR UPDATE", userID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	return err
}

func carArchiveTime(ctx context.Context, db rowQuerier, userID domain.UserID, carID domain.CarID) (*string, error) {
	var archivedAt *string
	const q = `
		SELECT c.archived_at FROM cars c JOIN users u ON u.id = c.user_id
		WHERE c.id = ? AND c.user_id = ? AND ` + claimedUserSQL
	err := db.QueryRowContext(ctx, q, carID, userID).Scan(&archivedAt)
	if err != nil && strings.Contains(err.Error(), "dadg_identities") {
		err = db.QueryRowContext(ctx, strings.Replace(q, claimedUserSQL, "u.telegram_id IS NOT NULL", 1), carID, userID).Scan(&archivedAt)
	}
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return archivedAt, err
}

func (s *GarageRepo) DeleteCar(ctx context.Context, userID domain.UserID, carID domain.CarID) ([]string, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if err = lockCarIDForWrite(ctx, tx, s.IsPostgres(), carID); err != nil {
		return nil, err
	}
	archivedAt, err := carArchiveTime(ctx, tx, userID, carID)
	if err != nil {
		return nil, err
	}
	if archivedAt == nil {
		return nil, ErrCarNotArchived
	}

	paths, err := carUploadPaths(ctx, tx, userID, carID)
	if err != nil {
		return nil, err
	}
	if _, err = tx.ExecContext(ctx, `
		UPDATE telegram_chat_state
		SET active_car_id = NULL, mode = 'idle', draft_json = '{}',
		    pending_file_path = NULL, pending_file_name = NULL, pending_content_type = NULL,
		    pending_size_bytes = NULL, last_expense_id = NULL, last_attachment_id = NULL,
		    last_intake_batch_id = NULL, updated_at = ?
		WHERE user_id = ? AND active_car_id = ?`, domain.Timestamp(), userID, carID); err != nil {
		return nil, err
	}
	if _, err = tx.ExecContext(ctx, `
		UPDATE telegram_chat_state
		SET last_intake_batch_id = NULL
		WHERE last_intake_batch_id IN (SELECT id FROM telegram_intake_batches WHERE car_id = ?)`, carID); err != nil {
		return nil, err
	}
	if _, err = tx.ExecContext(ctx, "DELETE FROM telegram_intake_batches WHERE car_id = ?", carID); err != nil {
		return nil, err
	}
	if _, err = tx.ExecContext(ctx, "DELETE FROM cars WHERE id = ? AND user_id = ?", carID, userID); err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	return paths, nil
}

func carUploadPaths(ctx context.Context, tx *sql.Tx, userID domain.UserID, carID domain.CarID) ([]string, error) {
	rows, err := tx.QueryContext(ctx, `
		WITH uploads(path) AS (
		    SELECT photo_path FROM cars WHERE id = ?1 AND user_id = ?2
		    UNION
		    SELECT file_path FROM attachments WHERE car_id = ?1
		    UNION SELECT file_path FROM car_notes WHERE car_id = ?1
            UNION SELECT uploaded_path FROM mcp_attachment_uploads WHERE car_id = ?1
		    UNION
		    SELECT file_path FROM symptoms WHERE car_id = ?1

		    UNION SELECT file_path FROM symptom_attachments WHERE car_id = ?1
		    UNION SELECT file_path FROM incident_case_files WHERE car_id = ?1

		    UNION SELECT photo_path FROM parking_sessions WHERE car_id = ?1
		    UNION
		    SELECT attachments.file_path
		    FROM telegram_intake_batches
		    JOIN attachments ON attachments.id = telegram_intake_batches.attachment_id
		    WHERE telegram_intake_batches.car_id = ?1
		    UNION
		    SELECT pending_file_path FROM telegram_chat_state WHERE user_id = ?2 AND active_car_id = ?1
		)
		SELECT path FROM uploads
		WHERE path IS NOT NULL AND path <> ''
		  AND NOT EXISTS (SELECT 1 FROM cars WHERE photo_path = path AND id <> ?1)
		  AND NOT EXISTS (SELECT 1 FROM attachments WHERE file_path = path AND car_id <> ?1)
		  AND NOT EXISTS (SELECT 1 FROM symptoms WHERE file_path = path AND car_id <> ?1)

		  AND NOT EXISTS (SELECT 1 FROM symptom_attachments WHERE file_path = path AND car_id <> ?1)
		  AND NOT EXISTS (SELECT 1 FROM incident_case_files WHERE file_path = path AND car_id <> ?1)

		  AND NOT EXISTS (
		      SELECT 1 FROM telegram_intake_batches
		      JOIN attachments ON attachments.id = telegram_intake_batches.attachment_id
		      WHERE attachments.file_path = path AND telegram_intake_batches.car_id <> ?1
		  )
		  AND NOT EXISTS (
		      SELECT 1 FROM telegram_chat_state
		      WHERE pending_file_path = path AND (user_id IS DISTINCT FROM ?2 OR active_car_id IS DISTINCT FROM ?1)
		  )
		ORDER BY path`, carID, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var paths []string
	for rows.Next() {
		var path string
		if err = rows.Scan(&path); err != nil {
			return nil, err
		}
		paths = append(paths, path)
	}
	return paths, rows.Err()
}

type carScopeRow struct {
	UserID int64 `db:"user_id"`
	CarID  int64 `db:"id"`
}

func (r carScopeRow) toDomain() domain.CarScope {
	return domain.CarScope{UserID: domain.UserID(r.UserID), CarID: domain.CarID(r.CarID)}
}

func (s *GarageRepo) CarScope(ctx context.Context, userID domain.UserID, carID domain.CarID) (domain.CarScope, error) {
	const q = `
		SELECT c.user_id AS user_id, c.id AS id FROM cars c JOIN users u ON u.id = c.user_id
		WHERE c.user_id = ? AND c.id = ? AND ` + claimedUserSQL
	row, err := scanOne[carScopeRow](ctx, s.DB, q, userID, carID)
	if err != nil && strings.Contains(err.Error(), "dadg_identities") {
		row, err = scanOne[carScopeRow](ctx, s.DB, strings.Replace(q, claimedUserSQL, "u.telegram_id IS NOT NULL", 1), userID, carID)
	}
	if err != nil {
		return domain.CarScope{}, err
	}
	return row.toDomain(), nil
}

func (s *GarageRepo) ActiveCarScope(ctx context.Context, userID domain.UserID) (domain.CarScope, error) {
	cars, err := s.Cars(ctx, userID)
	if err != nil {
		return domain.CarScope{}, err
	}
	for _, car := range cars {
		if car.ArchivedAt == nil {
			owner := car.OwnerUserID
			if owner == 0 {
				owner = userID
			}
			return domain.CarScope{UserID: owner, CarID: car.ID}, nil
		}
	}
	return domain.CarScope{}, ErrNotFound
}

func (s *GarageRepo) ActiveCarScopes(ctx context.Context) ([]domain.CarScope, error) { // Rotate cars after each fuel alert so a still-open gap in the first
	// car doesn't monopolize the owner's three-day delivery allowance.
	rows, err := scanAll[carScopeRow](ctx, s.DB, `
		SELECT c.user_id AS user_id, c.id AS id FROM cars c JOIN users u ON u.id = c.user_id
		WHERE c.archived_at IS NULL AND (u.telegram_id IS NOT NULL OR `+reminderJobHasRecipient+`)
		ORDER BY c.user_id, COALESCE((SELECT MAX(id) FROM missed_fuel_reminders WHERE car_id = c.id), 0), c.id`)
	if err != nil {
		return nil, err
	}
	scopes := make([]domain.CarScope, 0, len(rows))
	for i := range rows {
		scopes = append(scopes, rows[i].toDomain())
	}
	return scopes, nil
}
