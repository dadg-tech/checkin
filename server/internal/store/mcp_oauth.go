package store

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"time"

	"checkin/server/internal/domain"
)

const MCPAccessLifetime = time.Hour
const MCPGrantLifetime = 90 * 24 * time.Hour

func (s *IntegrationRepo) SaveMCPCode(ctx context.Context, id domain.UserID, digest []byte, client, challenge string, scopes MCPScopes, cars []domain.CarID, now time.Time) error {
	if len(cars) == 0 {
		return ErrNotFound
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, `DELETE FROM mcp_tokens WHERE oauth_client IS NOT NULL AND expires_at <= ?`, now.Unix()); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `DELETE FROM mcp_oauth_codes WHERE token_id IS NULL AND expires_at <= ?`, now.Unix()); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO mcp_oauth_codes(digest,user_id,client_id,challenge,scopes,expires_at) VALUES(?,?,?,?,?,?)`, digest, id, client, challenge, scopes, now.Add(2*time.Minute).Unix())
	if err != nil {
		return err
	}
	for _, car := range cars {
		err = tx.QueryRowContext(ctx, `INSERT INTO mcp_oauth_cars(code_digest,car_id)
			SELECT ?,id FROM cars WHERE id=? AND user_id=? RETURNING car_id`, digest, car, id).Scan(&car)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
	}
	return tx.Commit()
}

type MCPCredentials struct {
	Client          string
	Access, Refresh []byte
}

func (s *IntegrationRepo) ExchangeMCPCode(ctx context.Context, code []byte, challenge, name string, next MCPCredentials, now time.Time) (MCPScopes, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	// Keep the PKCE binding for the lifetime of the grant, including after rotation.
	result, err := tx.ExecContext(ctx, `DELETE FROM mcp_tokens WHERE id=(
		SELECT token_id FROM mcp_oauth_codes WHERE digest=? AND client_id=? AND challenge=?)`, code, next.Client, challenge)
	if err != nil {
		return 0, err
	}
	if n, err := result.RowsAffected(); err != nil {
		return 0, err
	} else if n != 0 {
		if err = tx.Commit(); err != nil {
			return 0, err
		}
		return 0, ErrNotFound
	}
	var id int64
	var scopes MCPScopes
	err = tx.QueryRowContext(ctx, `INSERT INTO mcp_tokens(user_id,name,digest,created_at,expires_at,scopes,oauth_client,refresh_digest,access_expires_at)
		SELECT user_id,?,?,?,?,scopes,client_id,?,? FROM mcp_oauth_codes
		WHERE digest=? AND client_id=? AND challenge=? AND token_id IS NULL AND expires_at>?
		RETURNING id,scopes`, name, next.Access, now.Unix(), now.Add(MCPGrantLifetime).Unix(), next.Refresh, now.Add(MCPAccessLifetime).Unix(), code, next.Client, challenge, now.Unix()).Scan(&id, &scopes)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, ErrNotFound
	}
	if err != nil {
		return 0, err
	}
	linked, err := tx.ExecContext(ctx, `UPDATE mcp_oauth_codes SET token_id=? WHERE digest=?`, id, code)
	if err != nil {
		return 0, err
	}
	if n, err := linked.RowsAffected(); err != nil {
		return 0, err
	} else if n == 0 {
		return 0, ErrNotFound
	}
	return scopes, tx.Commit()
}

type MCPRotation struct {
	Scopes    MCPScopes
	ExpiresIn int64
}

func (s *IntegrationRepo) RotateMCPToken(ctx context.Context, previous []byte, next MCPCredentials, now time.Time) (MCPRotation, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return MCPRotation{}, err
	}
	defer tx.Rollback()
	var id int64
	var rotation MCPRotation
	err = tx.QueryRowContext(ctx, `UPDATE mcp_tokens SET digest=?1, refresh_digest=?2, access_expires_at=CASE WHEN expires_at < ?3 THEN expires_at ELSE ?3 END
		WHERE refresh_digest=?4 AND oauth_client=?5 AND expires_at>?6 RETURNING id,scopes,access_expires_at-CAST(?7 AS BIGINT)`,
		next.Access, next.Refresh, now.Add(MCPAccessLifetime).Unix(), previous, next.Client, now.Unix(), now.Unix()).Scan(&id, &rotation.Scopes, &rotation.ExpiresIn)
	if errors.Is(err, sql.ErrNoRows) {
		if _, err = tx.ExecContext(ctx, `DELETE FROM mcp_tokens WHERE oauth_client=? AND id=(SELECT token_id FROM mcp_used_refresh WHERE digest=?)`, next.Client, previous); err != nil {
			return MCPRotation{}, err
		}
		if err = tx.Commit(); err != nil {
			return MCPRotation{}, err
		}
		return MCPRotation{}, ErrNotFound
	}
	if err != nil {
		return MCPRotation{}, err
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO mcp_used_refresh(digest,token_id) VALUES(?,?)`, previous, id); err != nil {
		return MCPRotation{}, err
	}
	return rotation, tx.Commit()
}

func (s *IntegrationRepo) RevokeMCPOAuth(ctx context.Context, client string, digest []byte) error {
	_, err := s.DB.ExecContext(ctx, `DELETE FROM mcp_tokens WHERE oauth_client=? AND
		(digest=? OR refresh_digest=? OR id=(SELECT token_id FROM mcp_used_refresh WHERE digest=?))`, client, digest, digest, digest)
	return err
}

type MCPCarGrant struct {
	TokenID  int64
	Cars     []domain.CarID
	Active   domain.CarID
	Passport bool
}

func (g MCPCarGrant) AllowsPassportEdit() bool {
	return g.TokenID == 0 || g.Passport
}

func (g MCPCarGrant) Allows(id domain.CarID) bool {
	return g.TokenID == 0 || slices.Contains(g.Cars, id)
}

func (s *IntegrationRepo) MCPOAuthCars(ctx context.Context, digest []byte) (MCPCarGrant, error) {
	var grant MCPCarGrant
	rows, err := s.DB.QueryContext(ctx, `SELECT t.id, c.id, c.archived_at IS NULL, t.scopes & ? != 0
		FROM mcp_tokens t JOIN mcp_oauth_codes o ON o.token_id=t.id
		JOIN mcp_oauth_cars g ON g.code_digest=o.digest
		JOIN cars c ON c.id=g.car_id AND c.user_id=t.user_id
		WHERE t.digest=? ORDER BY c.id`, MCPPassport, digest)
	if err != nil {
		return grant, err
	}
	defer rows.Close()
	for rows.Next() {
		var id domain.CarID
		var active bool
		if err := rows.Scan(&grant.TokenID, &id, &active, &grant.Passport); err != nil {
			return grant, err
		}
		grant.Cars = append(grant.Cars, id)
		if active && grant.Active == 0 {
			grant.Active = id
		}
	}
	if err := rows.Err(); err != nil {
		return grant, err
	}
	if grant.TokenID == 0 {
		return grant, ErrNotFound
	}
	return grant, nil
}
