package store

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"time"

	"checkin/server/internal/domain"
)

// These bits are persisted in mcp_tokens. A token grants only the selected groups.
type MCPScopes uint16

const (
	MCPWrite            MCPScopes = 1
	MCPRead             MCPScopes = 2
	MCPPassport         MCPScopes = 4
	MCPManage           MCPScopes = 8
	MCPEditExpenses     MCPScopes = 16
	MCPEditCar          MCPScopes = 32
	MCPManageCars       MCPScopes = 64
	MCPImportExpenses   MCPScopes = 128
	MCPAttachments      MCPScopes = 256
	MCPEditRecords      MCPScopes = 512
	MCPManageRecords    MCPScopes = 1024
	MCPEditPassport     MCPScopes = 2048
	MCPSiteScopes                 = MCPRead | MCPWrite | MCPEditCar
	MCPSiteManageScopes           = MCPSiteScopes | MCPManageCars
	MCPAll                        = MCPWrite | MCPRead | MCPPassport | MCPManage | MCPEditExpenses | MCPEditCar | MCPManageCars | MCPImportExpenses | MCPAttachments | MCPEditRecords | MCPManageRecords | MCPEditPassport
)

var mcpScopeNames = [...]string{"write", "read", "passport", "manage", "edit_expenses", "edit_car", "manage_cars", "import_expenses", "attachments", "edit_records", "manage_records", "edit_passport"}

func ParseMCPScopes(names []string) (MCPScopes, error) {
	if len(names) == 0 {
		return 0, &domain.ValidationError{Field: "scopes", Message: "Выберите хотя бы одно право доступа."}
	}
	var scopes MCPScopes
	for _, name := range names {
		i := slices.Index(mcpScopeNames[:], name)
		if i < 0 || scopes&(1<<i) != 0 {
			return 0, &domain.ValidationError{Field: "scopes", Message: "Неизвестное или повторяющееся право доступа."}
		}
		scopes |= 1 << i
	}
	return scopes, nil
}

func (scopes MCPScopes) Names() []string {
	var names []string
	for i, name := range mcpScopeNames {
		if scopes&(1<<i) != 0 {
			names = append(names, name)
		}
	}
	return names
}

type MCPToken struct {
	ID         int64      `json:"id"`
	Name       string     `json:"name"`
	Scopes     []string   `json:"scopes"`
	OAuthID    string     `json:"oauthClientId,omitempty"`
	LastUsedAt *time.Time `json:"lastUsedAt,omitempty"`
	CreatedAt  time.Time  `json:"createdAt"`
	ExpiresAt  time.Time  `json:"expiresAt"`
}

func (s *IntegrationRepo) IssueMCPToken(ctx context.Context, userID domain.UserID, name string, digest []byte, now time.Time, scopes MCPScopes) (MCPToken, error) {
	item := MCPToken{Name: name, Scopes: scopes.Names(), CreatedAt: now.UTC().Truncate(time.Second)}
	item.ExpiresAt = item.CreatedAt.Add(90 * 24 * time.Hour)
	err := s.DB.QueryRowContext(ctx, `
		INSERT INTO mcp_tokens (user_id, name, digest, created_at, expires_at, scopes)
		VALUES (?, ?, ?, ?, ?, ?) RETURNING id`, userID, name, digest, item.CreatedAt.Unix(), item.ExpiresAt.Unix(), scopes).Scan(&item.ID)
	return item, err
}

func (s *IntegrationRepo) MCPTokens(ctx context.Context, userID domain.UserID, now time.Time) ([]MCPToken, error) {
	return queryItems(ctx, s.DB, func(row scanner) (MCPToken, error) {
		var item MCPToken
		var scopes MCPScopes
		var created, expires int64
		var last *int64
		if err := row.Scan(&item.ID, &item.Name, &created, &expires, &scopes, &last, &item.OAuthID); err != nil {
			return item, err
		}
		if last != nil {
			item.LastUsedAt = new(time.Unix(*last, 0).UTC())
		}
		item.Scopes = scopes.Names()
		item.CreatedAt = time.Unix(created, 0).UTC()
		item.ExpiresAt = time.Unix(expires, 0).UTC()
		return item, nil
	}, `
		SELECT id, name, created_at, expires_at, scopes, last_used_at, coalesce(oauth_client, '') FROM mcp_tokens
		WHERE user_id = ? AND expires_at > ? ORDER BY id DESC`, userID, now.Unix())
}

func (s *IntegrationRepo) RevokeMCPToken(ctx context.Context, userID domain.UserID, id int64) error {
	_, err := s.DB.ExecContext(ctx, `DELETE FROM mcp_tokens WHERE user_id = ? AND id = ?`, userID, id)
	return err
}

// RevokeAllMCP ends every MCP connection of the account, including sign-ins that
// have a code but no token yet. Codes go first: a concurrent exchange either
// commits before that and its token is deleted, or finds its code gone.
func (s *IntegrationRepo) RevokeAllMCP(ctx context.Context, userID domain.UserID) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `DELETE FROM mcp_oauth_codes WHERE user_id = ?`, userID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM mcp_tokens WHERE user_id = ?`, userID); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *IntegrationRepo) MCPTokenAccess(ctx context.Context, digest []byte, now time.Time) (domain.UserID, MCPScopes, error) {
	var userID domain.UserID
	var scopes MCPScopes
	var last *int64
	err := s.DB.QueryRowContext(ctx, `
		SELECT t.user_id, t.scopes, t.last_used_at
		FROM mcp_tokens AS t JOIN users AS u ON u.id = t.user_id
		WHERE t.digest = ? AND t.expires_at > ? AND u.telegram_id > 0
		  AND (t.access_expires_at IS NULL OR t.access_expires_at > ?)`, digest, now.Unix(), now.Unix()).Scan(&userID, &scopes, &last)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, 0, ErrNotFound
	}
	// A client may send many RPCs per minute. Avoid taking a write lock for every call.
	if err == nil && (last == nil || *last <= now.Unix()-60) {
		_, err = s.DB.ExecContext(ctx, `UPDATE mcp_tokens SET last_used_at = ? WHERE digest = ? AND (last_used_at IS NULL OR last_used_at <= ?)`, now.Unix(), digest, now.Unix()-60)
	}
	return userID, scopes, err
}
