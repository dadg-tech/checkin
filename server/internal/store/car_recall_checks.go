package store

import (
	"context"
	"database/sql"
	"errors"
	"regexp"

	"checkin/server/internal/domain"
)

var recallCampaignID = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,95}$`)

func (s *CarStore) RecallChecks(ctx context.Context) ([]domain.CarRecallCheck, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if err := s.requireCarTx(ctx, tx, false); err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, `
		SELECT campaign_id, status, checked_at`+authorColumn+`
		FROM car_recall_checks WHERE car_id = ? ORDER BY campaign_id`, s.scope.CarID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	checks := []domain.CarRecallCheck{}
	for rows.Next() {
		var check domain.CarRecallCheck
		var author sql.NullString
		if err := rows.Scan(&check.CampaignID, &check.Status, &check.CheckedAt, &author); err != nil {
			return nil, err
		}
		check.CreatedBy = decodeAuthor(author)
		checks = append(checks, check)
	}
	return checks, rows.Err()
}

func (s *CarStore) SaveRecallCheck(ctx context.Context, campaignID string, status domain.RecallCheckStatus) (domain.CarRecallCheck, error) {
	if !status.Valid() {
		return domain.CarRecallCheck{}, &domain.ValidationError{Field: "status", Message: "Выберите статус проверки."}
	}
	tx, err := s.beginRecallCheckWrite(ctx, campaignID)
	if err != nil {
		return domain.CarRecallCheck{}, err
	}
	defer tx.Rollback()

	check := domain.CarRecallCheck{CampaignID: campaignID, Status: status, CheckedAt: domain.Timestamp()}
	actor := s.scope.ActorID
	if actor == 0 {
		actor = s.scope.UserID
	}
	var author sql.NullString
	err = tx.QueryRowContext(ctx, `
		INSERT INTO car_recall_checks (car_id, campaign_id, status, checked_at, created_by_user_id)
		VALUES (?, ?, ?, ?, ?)
		ON CONFLICT (car_id, campaign_id) DO UPDATE SET
			status = excluded.status, checked_at = excluded.checked_at
		RETURNING status`+authorColumn,
		s.scope.CarID, campaignID, status, check.CheckedAt, actor).Scan(&check.Status, &author)
	if err != nil {
		return domain.CarRecallCheck{}, err
	}
	check.CreatedBy = decodeAuthor(author)
	return check, tx.Commit()
}

func (s *CarStore) DeleteRecallCheck(ctx context.Context, campaignID string) error {
	tx, err := s.beginRecallCheckWrite(ctx, campaignID)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `DELETE FROM car_recall_checks WHERE car_id = ? AND campaign_id = ?`, s.scope.CarID, campaignID); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *CarStore) beginRecallCheckWrite(ctx context.Context, campaignID string) (*sql.Tx, error) {
	if !recallCampaignID.MatchString(campaignID) {
		return nil, &domain.ValidationError{Field: "campaignId", Message: "Некорректный идентификатор кампании."}
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	if err = s.requireActiveCarTx(ctx, tx); err == nil && s.scope.Role == string(domain.RoleEditor) {
		var author sql.NullInt64
		err = tx.QueryRowContext(ctx, `
			SELECT created_by_user_id FROM car_recall_checks WHERE car_id = ? AND campaign_id = ?`,
			s.scope.CarID, campaignID).Scan(&author)
		if errors.Is(err, sql.ErrNoRows) {
			err = nil
		} else if err == nil {
			err = s.requireRecordAuthor(author)
		}
	}
	if err != nil {
		tx.Rollback()
		return nil, err
	}
	return tx, nil
}
