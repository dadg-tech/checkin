package store

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"checkin/server/internal/app/garage"
	"checkin/server/internal/domain"
)

// Only the submitted fields enter the receipt. A replay must not reapply an
// old patch over subsequent edits made in the garage.
type MCPCarChanges struct {
	Name, Spec, Plate, VIN *string
	Items                  []domain.CarPassportItem
}

func (s *MCPRepo) MCPUpdateCar(ctx context.Context, patch MCPCarChanges, key string) (int64, bool, error) {
	if err := s.requireOwner(ctx); err != nil {
		return 0, false, err
	}
	profile, items, err := garage.PrepareMCPCarPatch(garage.ProfilePatch{
		Name: patch.Name, Spec: patch.Spec, Plate: patch.Plate, VIN: patch.VIN,
	}, patch.Items)
	if err != nil {
		return 0, false, err
	}
	patch = MCPCarChanges{Name: profile.Name, Spec: profile.Spec, Plate: profile.Plate, VIN: profile.VIN, Items: items}
	id := s.scope.CarID
	return s.mcpAction(ctx, key, int64(id), patch, func(tx *sql.Tx) (int64, error) {
		car, err := queryCar(ctx, tx, id)
		if err != nil {
			return 0, err
		}
		if err := garage.ApplyProfilePatch(&car, profile); err != nil {
			return 0, err
		}
		if err := domain.ValidateCar(car); err != nil {
			return 0, err
		}
		if len(items) > 0 {
			passport, err := queryCarPassport(ctx, tx, s.isPG(), id)
			if err != nil {
				return 0, err
			}
			if err := garage.MergePassportItems(&passport, items); err != nil {
				return 0, err
			}
			if err := savePassportItems(ctx, tx, id, passport.Items); err != nil {
				return 0, err
			}
		}
		if err := s.writeCarProfile(ctx, tx, car, nil, &car.VIN); err != nil {
			return 0, err
		}
		return int64(id), nil
	})
}

// Each connection has at most one pending upload per car. Revocation cascades
// to pending uploads. Never put the OAuth credential in an upload URL.
func (s *MCPRepo) PrepareMCPCover(ctx context.Context, token, ticket, hash []byte, key string, now time.Time) error {
	if err := s.requireOwner(ctx); err != nil {
		return err
	}
	res, err := s.DB.ExecContext(ctx, `INSERT INTO mcp_cover_uploads(digest,token_id,car_id,file_hash,request_key,previous_path,expires_at)
	SELECT ?,t.id,c.id,?,?,c.photo_path,? FROM mcp_tokens t JOIN cars c ON c.user_id=t.user_id
	WHERE t.digest=? AND t.user_id=? AND t.scopes & ? != 0 AND c.id=? AND c.archived_at IS NULL
	AND t.expires_at>? AND (t.access_expires_at IS NULL OR t.access_expires_at>?)
	ON CONFLICT(token_id,car_id) DO UPDATE SET digest=excluded.digest, file_hash=excluded.file_hash,
	request_key=excluded.request_key, previous_path=excluded.previous_path, expires_at=excluded.expires_at`,
		ticket, hash, key, now.Add(5*time.Minute).Unix(), token, s.scope.UserID, MCPEditCar, s.scope.CarID, now.Unix(), now.Unix())
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil {
		return err
	} else if n != 1 {
		return ErrNotFound
	}
	return nil
}

type MCPCoverUpload struct {
	UserID   domain.UserID
	CarID    domain.CarID
	FileHash []byte
}

func (s *IntegrationRepo) MCPCoverUpload(ctx context.Context, ticket []byte, now time.Time) (MCPCoverUpload, error) {
	var u MCPCoverUpload
	err := s.DB.QueryRowContext(ctx, `SELECT t.user_id,p.car_id,p.file_hash FROM mcp_cover_uploads p
	JOIN mcp_tokens t ON t.id=p.token_id JOIN cars c ON p.car_id=c.id AND c.user_id=t.user_id
	WHERE p.digest=? AND p.expires_at>? AND t.expires_at>? AND (t.access_expires_at IS NULL OR t.access_expires_at>?)
	AND t.scopes & ? != 0 AND c.archived_at IS NULL AND c.photo_path IS NOT DISTINCT FROM p.previous_path`,
		ticket, now.Unix(), now.Unix(), now.Unix(), MCPEditCar).Scan(&u.UserID, &u.CarID, &u.FileHash)
	if errors.Is(err, sql.ErrNoRows) {
		return u, ErrNotFound
	}
	return u, err
}

func (s *MCPRepo) ApplyMCPCover(ctx context.Context, ticket, hash []byte, path, mime string, size int64, now time.Time) (*string, bool, error) {
	if err := s.requireOwner(ctx); err != nil {
		return nil, false, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, false, err
	}
	defer tx.Rollback()
	if err := s.lockCarForWrite(ctx, tx); err != nil {
		return nil, false, err
	}
	var previous *string
	var key string
	err = tx.QueryRowContext(ctx, `DELETE FROM mcp_cover_uploads WHERE digest=? AND file_hash=? AND car_id=? AND expires_at>?
	AND token_id IN (SELECT t.id FROM mcp_tokens t JOIN cars c ON t.user_id=c.user_id
	WHERE t.user_id=? AND c.id=? AND c.archived_at IS NULL AND c.photo_path IS NOT DISTINCT FROM mcp_cover_uploads.previous_path
	AND t.scopes & ? != 0 AND t.expires_at>? AND (t.access_expires_at IS NULL OR t.access_expires_at>?))
	RETURNING previous_path,request_key`, ticket, hash, s.scope.CarID, now.Unix(), s.scope.UserID, s.scope.CarID, MCPEditCar, now.Unix(), now.Unix()).Scan(&previous, &key)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, false, ErrNotFound
	}
	if err != nil {
		return nil, false, err
	}
	_, changed, err := s.recordActionTx(ctx, tx, key, hash, func(tx *sql.Tx) (int64, error) {
		if err := s.checkMediaQuota(ctx, tx, size, 1, true); err != nil {
			return 0, err
		}
		stamp := domain.Timestamp()
		_, err := tx.ExecContext(ctx, `UPDATE cars SET photo_path=?,photo_content_type=?,photo_updated_at=?,photo_size_bytes=?,updated_at=?,photo_style='studio',photo_focal_y=50 WHERE id=?`, path, mime, stamp, size, stamp, s.scope.CarID)
		if err != nil {
			return 0, err
		}
		return int64(s.scope.CarID), syncCover(ctx, tx, s.covers, s.scope.CarID, nil)
	})
	if err != nil {
		return nil, false, err
	}
	return previous, changed, tx.Commit()
}
