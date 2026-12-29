package store

import (
	"context"

	"database/sql"

	"errors"
	"net/url"
	"strings"
	"time"

	"checkin/server/internal/app/caraccess"
	"checkin/server/internal/app/invitations"
	"checkin/server/internal/domain"
)

var (
	ErrCarForbidden    = caraccess.ErrCarForbidden
	ErrRecordForbidden = errors.New("record belongs to another participant")
	ErrFamilyLimit     = errors.New("family member limit reached")
	ErrFamilyForbidden = invitations.ErrFamilyForbidden
)

type CarPerm = caraccess.Permission

const (
	PermRead       = caraccess.Read
	PermRecord     = caraccess.Record
	PermRecordFuel = caraccess.RecordFuel
	PermManage     = caraccess.Manage
)

type FamilyMember struct {
	CarID       domain.CarID  `json:"carId"`
	UserID      domain.UserID `json:"userId"`
	DisplayName string        `json:"displayName"`
	Role        string        `json:"role"`
	CreatedAt   string        `json:"createdAt"`
}

type FamilyInvite struct {
	CarID      domain.CarID `json:"carId"`
	ID         int64        `json:"id"`
	Role       string       `json:"role"`
	URL        string       `json:"url,omitempty"`
	ShareURL   string       `json:"shareUrl,omitempty"`
	CreatedAt  string       `json:"createdAt"`
	RedeemedAt *string      `json:"redeemedAt"`
	RevokedAt  *string      `json:"revokedAt"`
	code       string
}

type FamilyStatus struct {
	Limit     int            `json:"limit"`
	Used      int            `json:"used"`
	Remaining int            `json:"remaining"`
	Members   []FamilyMember `json:"members"`
	Invites   []FamilyInvite `json:"invites"`
}

func (s *AccountRepo) AuthorizeCar(ctx context.Context, actorID domain.UserID, carID domain.CarID, perm CarPerm) (domain.CarScope, error) {
	var ownerID domain.UserID
	var ownerName, memberRole string
	const authQuery = `
		SELECT c.user_id, u.display_name,
		  COALESCE((SELECT m.role FROM car_members m
		    WHERE m.owner_user_id = c.user_id AND m.car_id = c.id
		      AND m.member_user_id = ?2 AND m.revoked_at IS NULL), '')
		FROM cars c JOIN users u ON u.id = c.user_id
		WHERE c.id = ?1 AND ` + claimedUserSQL + `
		  AND (c.user_id = ?2 OR EXISTS (
		      SELECT 1 FROM car_members m
		      WHERE m.owner_user_id = c.user_id AND m.car_id = c.id
		        AND m.member_user_id = ?2 AND m.revoked_at IS NULL
		  ))`
	err := s.DB.QueryRowContext(ctx, authQuery, carID, actorID).Scan(&ownerID, &ownerName, &memberRole)
	if err != nil && strings.Contains(err.Error(), "dadg_identities") {
		legacy := strings.Replace(authQuery, claimedUserSQL, "u.telegram_id IS NOT NULL", 1)
		err = s.DB.QueryRowContext(ctx, legacy, carID, actorID).Scan(&ownerID, &ownerName, &memberRole)
	}
	if errors.Is(err, sql.ErrNoRows) {
		return domain.CarScope{}, ErrNotFound
	}
	if err != nil {
		return domain.CarScope{}, err
	}
	role := domain.RoleOwner
	if ownerID != actorID {
		role = domain.AccessRole(memberRole)
		if role == "" {
			role = domain.RoleEditor
		}
	}
	owner, err := s.owner.User(ctx, ownerID)
	if err != nil {
		return domain.CarScope{}, err
	}
	scope := domain.CarScope{
		UserID: ownerID, CarID: carID, ActorID: actorID, Role: string(role),
		OwnerName: ownerName, WritesAllowed: role != domain.RoleViewer && owner.Access.AllowsWrite(),
	}
	return caraccess.CheckScope(scope, perm)
}

func (s *AccountRepo) ClassifyInvite(ctx context.Context, code string) (string, error) {
	if code == "" {
		return "", nil
	}
	var family, beta bool
	err := s.DB.QueryRowContext(ctx, `
		SELECT
			EXISTS (SELECT 1 FROM garage_member_invites WHERE code = ?),
			EXISTS (SELECT 1 FROM beta_invites WHERE code = ?)`, linkDigest(code), linkDigest(code)).Scan(&family, &beta)
	if err != nil {
		return "", err
	}
	if family {
		return "family", nil
	}
	if beta {
		return "beta", nil
	}
	return "", nil
}

func (s *storeCore) familyUsed(ctx context.Context, db rowQuerier, ownerID domain.UserID) (int, error) {
	var used int
	cutoff := time.Now().UTC().Add(-7 * 24 * time.Hour).Format(time.RFC3339Nano)
	err := db.QueryRowContext(ctx, `
		SELECT
			(SELECT COUNT(DISTINCT member_user_id) FROM car_members WHERE owner_user_id = ? AND revoked_at IS NULL) +
			(SELECT COUNT(*) FROM garage_member_invites
			 WHERE owner_user_id = ? AND redeemed_at IS NULL AND revoked_at IS NULL AND created_at > ?)`,
		ownerID, ownerID, cutoff).Scan(&used)
	return used, err
}

func familyStatusFrom(used int) FamilyStatus {
	remaining := max(0, domain.FamilyMemberLimit-used)
	return FamilyStatus{Limit: domain.FamilyMemberLimit, Used: used, Remaining: remaining, Members: []FamilyMember{}, Invites: []FamilyInvite{}}
}

func (s *AccountRepo) FamilyStatus(ctx context.Context, ownerID domain.UserID) (FamilyStatus, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return FamilyStatus{}, err
	}
	defer tx.Rollback()
	used, err := s.familyUsed(ctx, tx, ownerID)
	if err != nil {
		return FamilyStatus{}, err
	}
	status := familyStatusFrom(used)
	rows, err := tx.QueryContext(ctx, `
		SELECT m.car_id, m.member_user_id, u.display_name, m.role, m.created_at
		FROM car_members m JOIN users u ON u.id = m.member_user_id
		WHERE m.owner_user_id = ? AND m.revoked_at IS NULL
		ORDER BY m.created_at, m.member_user_id, m.car_id`, ownerID)
	if err != nil {
		return FamilyStatus{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var member FamilyMember
		if err = rows.Scan(&member.CarID, &member.UserID, &member.DisplayName, &member.Role, &member.CreatedAt); err != nil {
			return FamilyStatus{}, err
		}
		status.Members = append(status.Members, member)
	}
	if err = rows.Err(); err != nil {
		return FamilyStatus{}, err
	}
	cutoff := time.Now().UTC().Add(-7 * 24 * time.Hour).Format(time.RFC3339Nano)
	invites, err := tx.QueryContext(ctx, `
		SELECT car_id, id, role, created_at FROM garage_member_invites
		WHERE owner_user_id = ? AND redeemed_at IS NULL AND revoked_at IS NULL AND created_at > ?
		ORDER BY id`, ownerID, cutoff)
	if err != nil {
		return FamilyStatus{}, err
	}
	defer invites.Close()
	for invites.Next() {
		var invite FamilyInvite
		if err = invites.Scan(&invite.CarID, &invite.ID, &invite.Role, &invite.CreatedAt); err != nil {
			return FamilyStatus{}, err
		}
		status.Invites = append(status.Invites, invite)
	}
	if err = invites.Err(); err != nil {
		return FamilyStatus{}, err
	}
	return status, tx.Commit()
}

func (s *AccountRepo) CreateFamilyInvite(ctx context.Context, ownerID domain.UserID, carID domain.CarID, key string) (FamilyInvite, FamilyStatus, error) {
	return s.CreateFamilyInviteRole(ctx, ownerID, carID, key, string(domain.RoleEditor))
}

func (s *AccountRepo) CreateFamilyInviteRole(ctx context.Context, ownerID domain.UserID, carID domain.CarID, key, role string) (FamilyInvite, FamilyStatus, error) {
	if !domain.ValidMemberRole(role) {
		return FamilyInvite{}, FamilyStatus{}, &domain.ValidationError{Field: "role", Message: "Выберите роль участника: editor, fuel_only или viewer."}
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return FamilyInvite{}, FamilyStatus{}, err
	}
	defer tx.Rollback()
	archivedAt, err := carArchiveTime(ctx, tx, ownerID, carID)
	if err != nil {
		return FamilyInvite{}, FamilyStatus{}, err
	}
	if archivedAt != nil {
		return FamilyInvite{}, FamilyStatus{}, ErrNotFound
	}
	user, err := s.queryUser(ctx, tx, ownerID)
	if err != nil {
		return FamilyInvite{}, FamilyStatus{}, err
	}
	if !user.Access.AllowsWrite() {
		return FamilyInvite{}, FamilyStatus{}, domain.ErrAccessReadOnly
	}
	invite := FamilyInvite{CarID: carID, Role: role}
	var stored string
	var expired bool
	cutoff := time.Now().UTC().Add(-7 * 24 * time.Hour).Format(time.RFC3339Nano)
	err = tx.QueryRowContext(ctx, `
		SELECT id, code, role, created_at, redeemed_at, revoked_at, created_at <= ?
		FROM garage_member_invites WHERE owner_user_id = ? AND car_id = ? AND request_key = ?`, cutoff, ownerID, carID, key).
		Scan(&invite.ID, &stored, &invite.Role, &invite.CreatedAt, &invite.RedeemedAt, &invite.RevokedAt, &expired)
	if err == nil {
		invite.code = s.inviteCode(ownerID, carID, key, invite.CreatedAt)
		if invite.Role != role {
			return FamilyInvite{}, FamilyStatus{}, ErrIdempotencyConflict
		}
		if invite.RevokedAt != nil || expired || linkDigest(invite.code) != stored {
			return FamilyInvite{}, FamilyStatus{}, ErrInviteRevoked
		}
		used, err := s.familyUsed(ctx, tx, ownerID)
		if err != nil {
			return FamilyInvite{}, FamilyStatus{}, err
		}
		return invite, familyStatusFrom(used), tx.Commit()
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return FamilyInvite{}, FamilyStatus{}, err
	}
	used, err := s.familyUsed(ctx, tx, ownerID)
	if err != nil {
		return FamilyInvite{}, FamilyStatus{}, err
	}
	if used >= domain.FamilyMemberLimit {
		return FamilyInvite{}, FamilyStatus{}, ErrFamilyLimit
	}
	now := domain.Timestamp()
	invite.code = s.inviteCode(ownerID, carID, key, now)
	err = tx.QueryRowContext(ctx, `
		INSERT INTO garage_member_invites (code, owner_user_id, car_id, role, request_key, created_at)
		VALUES (?, ?, ?, ?, ?, ?) RETURNING id, role, created_at`,
		linkDigest(invite.code), ownerID, carID, role, key, now).Scan(&invite.ID, &invite.Role, &invite.CreatedAt)
	if err != nil {
		return FamilyInvite{}, FamilyStatus{}, err
	}
	if err = tx.Commit(); err != nil {
		return FamilyInvite{}, FamilyStatus{}, err
	}
	return invite, familyStatusFrom(used + 1), nil
}

func (inv FamilyInvite) WithLinks(username string) FamilyInvite {
	if username == "" || inv.code == "" {
		return inv
	}
	link := "https://t.me/" + username + "?start=fam_" + inv.code
	inv.URL = link
	inv.ShareURL = "https://t.me/share/url?" + url.Values{"url": {link}}.Encode()
	inv.code = ""
	return inv
}

func (s *AccountRepo) RevokeFamilyInvite(ctx context.Context, ownerID domain.UserID, id int64) error {
	var redeemed bool
	err := s.DB.QueryRowContext(ctx, `
		UPDATE garage_member_invites
		SET revoked_at = CASE WHEN redeemed_at IS NULL THEN COALESCE(revoked_at, ?) ELSE revoked_at END
		WHERE id = ? AND owner_user_id = ?
		RETURNING redeemed_at IS NOT NULL`, domain.Timestamp(), id, ownerID).Scan(&redeemed)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if redeemed {
		return ErrInviteRedeemed
	}
	return err
}

func (s *AccountRepo) RemoveFamilyMember(ctx context.Context, ownerID, memberID domain.UserID, carID domain.CarID) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := s.lockCarForWrite(ctx, tx, carID); err != nil {
		return err
	}
	result, err := tx.ExecContext(ctx, `
        UPDATE car_members SET revoked_at = COALESCE(revoked_at, ?)
		WHERE owner_user_id = ? AND member_user_id = ? AND car_id = ?`, domain.Timestamp(), ownerID, memberID, carID)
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
	if _, err := tx.ExecContext(ctx, `UPDATE maintenance_items SET assigned_user_id = NULL
        WHERE car_id = ? AND assigned_user_id = ?`, carID, memberID); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *AccountRepo) UpdateFamilyMemberRole(ctx context.Context, ownerID, memberID domain.UserID, carID domain.CarID, role string) error {
	if !domain.ValidMemberRole(role) {
		return &domain.ValidationError{Field: "role", Message: "Выберите роль участника: editor, fuel_only или viewer."}
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := s.lockCarForWrite(ctx, tx, carID); err != nil {
		return err
	}
	result, err := tx.ExecContext(ctx, `UPDATE car_members SET role = ?
        WHERE owner_user_id = ? AND member_user_id = ? AND car_id = ? AND revoked_at IS NULL
        AND EXISTS (SELECT 1 FROM cars WHERE id = car_members.car_id AND archived_at IS NULL)`,
		role, ownerID, memberID, carID)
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
	return tx.Commit()
}

func (s *AccountRepo) AdmitGarageMember(ctx context.Context, telegramID int64, name, code string) (domain.User, error) {
	if telegramID <= 0 {
		return domain.User{}, errInvalidTelegram
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.User{}, err
	}
	defer tx.Rollback()
	id, _, err := s.ensureUserRecord(ctx, tx, telegramID, name)
	if err != nil {
		return domain.User{}, err
	}
	if err = redeemFamilyInviteTx(ctx, tx, id, code); err != nil {
		return domain.User{}, err
	}
	user, err := s.queryUser(ctx, tx, id)
	if err != nil {
		return domain.User{}, err
	}
	return user, tx.Commit()
}

func redeemFamilyInviteTx(ctx context.Context, tx *sql.Tx, memberID domain.UserID, code string) error {
	var ownerID domain.UserID
	var carID domain.CarID
	var role string
	now := domain.Timestamp()
	cutoff := time.Now().UTC().Add(-7 * 24 * time.Hour).Format(time.RFC3339Nano)
	err := tx.QueryRowContext(ctx, `
		UPDATE garage_member_invites SET redeemed_by = ?, redeemed_at = ?
		WHERE code = ? AND owner_user_id <> ? AND redeemed_at IS NULL AND revoked_at IS NULL AND created_at > ?
		  AND EXISTS (SELECT 1 FROM cars c WHERE c.id = garage_member_invites.car_id
		              AND c.user_id = garage_member_invites.owner_user_id AND c.archived_at IS NULL)
		RETURNING owner_user_id, car_id, role`, memberID, now, linkDigest(code), memberID, cutoff).Scan(&ownerID, &carID, &role)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrInviteInvalid
	}
	if err != nil {
		return err
	}
	if !domain.ValidMemberRole(role) {
		role = string(domain.RoleEditor)
	}
	_, err = tx.ExecContext(ctx, `
		INSERT INTO car_members (owner_user_id, member_user_id, car_id, role, created_at)
		VALUES (?, ?, ?, ?, ?)
		ON CONFLICT (owner_user_id, member_user_id, car_id) DO UPDATE SET
			revoked_at = NULL, created_at = excluded.created_at, role = excluded.role
		WHERE car_members.revoked_at IS NOT NULL`,
		ownerID, memberID, carID, role, now)
	return err
}
