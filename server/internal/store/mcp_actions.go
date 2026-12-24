package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"checkin/server/internal/app/maintenance"
	"checkin/server/internal/domain"
)

// The key includes the MCP tool name. Record the normalized request and its
// receipt atomically with the edit, even for operations that create no log.
func (s *carCore) mcpAction(ctx context.Context, key string, targetID int64, input any, apply func(*sql.Tx) (int64, error)) (int64, bool, error) {
	return s.mcpActionWithResultKey(ctx, key, targetID, input, nil, apply)
}

func (s *carCore) mcpActionWithResultKey(ctx context.Context, key string, targetID int64, input any, resultKey *string, apply func(*sql.Tx) (int64, error)) (int64, bool, error) {
	if key == "" {
		return 0, false, &domain.ValidationError{Field: "idempotencyKey", Message: "Укажите ключ запроса."}
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return 0, false, err
	}
	defer tx.Rollback()
	if err = s.requireActiveCarTx(ctx, tx); err != nil {
		return 0, false, err
	}
	id, created, err := s.recordActionResultTx(ctx, tx, key, []any{targetID, input}, resultKey, apply)
	if err != nil || !created {
		return id, false, err
	}
	if err = tx.Commit(); err != nil {
		return 0, false, err
	}
	return id, true, nil
}

// The receipt table is shared by MCP and HTTP writes. Callers namespace their
// keys and commit the receipt and the corresponding edit in one transaction.
func (s *carCore) recordActionTx(ctx context.Context, tx *sql.Tx, key string, input any, apply func(*sql.Tx) (int64, error)) (int64, bool, error) {
	return s.recordActionResultTx(ctx, tx, key, input, nil, apply)
}

func (s *carCore) recordActionResultTx(ctx context.Context, tx *sql.Tx, key string, input any, resultKey *string, apply func(*sql.Tx) (int64, error)) (int64, bool, error) {
	raw, err := json.Marshal(input)
	if err != nil {
		return 0, false, err
	}
	digest := sha256.Sum256(raw)
	var resultID int64
	var matches bool
	var savedKey sql.NullString
	actor := s.scope.ActorID
	if actor == 0 {
		actor = s.scope.UserID
	}
	err = tx.QueryRowContext(ctx, `
		SELECT result_id, result_key, request_digest = ? AND (applied_at IS NULL OR actor_id IS NOT DISTINCT FROM ?)
		FROM mcp_action_receipts
		WHERE car_id = ? AND request_key = ?`, digest[:], actor, s.scope.CarID, key).Scan(&resultID, &savedKey, &matches)
	if err == nil {
		if !matches || savedKey.Valid != (resultKey != nil) {
			return 0, false, ErrIdempotencyConflict
		}
		if resultKey != nil {
			*resultKey = savedKey.String
		}
		return resultID, false, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return 0, false, err
	}

	resultID, err = apply(tx)
	if err != nil {
		return 0, false, err
	}
	var operation *string
	if rest, ok := strings.CutPrefix(key, "mcp:"); ok {
		if name, _, ok := strings.Cut(rest, ":"); ok {
			operation = &name
		}
	}
	_, err = tx.ExecContext(ctx, `
		INSERT INTO mcp_action_receipts(car_id, request_key, request_digest, result_id, actor_id, applied_at, operation, result_key)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, s.scope.CarID, key, digest[:], resultID, actor, domain.Timestamp(), operation, resultKey)
	if err != nil {
		return 0, false, err
	}
	return resultID, true, nil
}

func (s *MCPRepo) MCPPostponeMaintenance(ctx context.Context, id int64, input domain.PostponeMaintenanceInput, key, today string) (int64, bool, error) {
	if err := domain.ValidatePostponeMaintenance(input); err != nil {
		return 0, false, err
	}
	return s.mcpAction(ctx, key, id, input, func(tx *sql.Tx) (int64, error) {
		item, err := s.changeMaintenanceTx(ctx, tx, id, today, maintenance.PostponeSchedule(input, today))
		return item.ID, err
	})
}

func (s *MCPRepo) MCPCompleteMaintenance(ctx context.Context, id int64, input domain.CompleteMaintenanceInput, key, today string) (int64, bool, error) {
	return s.mcpAction(ctx, key, id, input, func(tx *sql.Tx) (int64, error) {
		item, err := maintenanceByID(ctx, tx, s.scope.CarID, id)
		if err != nil {
			return 0, err
		}
		result, err := s.completeMaintenanceTx(ctx, tx, item, input, "", today, nil)
		return result.Log.ID, err
	})
}

func (s *MCPRepo) MCPResolveIssue(ctx context.Context, id int64, input domain.ResolveIssueInput, key, today string) (int64, bool, error) {
	return s.mcpAction(ctx, key, id, input, func(tx *sql.Tx) (int64, error) {
		issue, err := issueByID(ctx, tx, s.scope.CarID, id)
		if err != nil {
			return 0, err
		}
		if issue.Status == domain.IssueResolved {
			return 0, ErrAlreadyResolved
		}
		result, err := s.resolveIssueTx(ctx, tx, issue, input, "", today)
		return result.Log.ID, err
	})
}
