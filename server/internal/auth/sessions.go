package auth

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"checkin/server/internal/domain"
)

func (s *Service) sessionAccount(ctx context.Context, id domain.UserID) (int64, bool, error) {
	var epoch, telegramID int64
	err := s.garage.DB.QueryRowContext(ctx, "SELECT session_epoch, COALESCE(telegram_id, 0) FROM users WHERE id = ?", id).Scan(&epoch, &telegramID)
	return epoch, telegramID > 0 && telegramID == s.config.OwnerTelegramID, err
}

func (s *Service) refreshDeadline(ctx context.Context, now time.Time, admin bool) error {
	idle, lifetime := 7*24*time.Hour, 30*24*time.Hour
	if admin {
		idle, lifetime = 30*time.Minute, 12*time.Hour
	}
	absolute := time.Unix(s.Sessions.GetInt64(ctx, "auth.at"), 0).Add(lifetime)
	if !now.Before(absolute) {
		return s.Sessions.Destroy(ctx)
	}
	deadline := now.Add(idle)
	if absolute.Before(deadline) {
		deadline = absolute
	}
	if delta := deadline.Sub(s.Sessions.Deadline(ctx)); delta < 0 || delta >= time.Minute {
		s.Sessions.SetDeadline(ctx, deadline)
	}
	return nil
}

func (s *Service) CheckSession(ctx context.Context) error {
	id := s.UserID(ctx)
	if id == 0 {
		return nil
	}
	fingerprint := s.Sessions.GetString(ctx, "auth.local")
	if s.LocalEnabled() != (fingerprint != "") || (fingerprint != "" && fingerprint != s.localFingerprint()) {
		return s.Sessions.Destroy(ctx)
	}
	epoch, admin, err := s.sessionAccount(ctx, id)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && epoch != s.Sessions.GetInt64(ctx, "auth.epoch")) {
		return s.Sessions.Destroy(ctx)
	}
	if err != nil {
		return err
	}
	return s.refreshDeadline(ctx, time.Now(), admin)
}

func (s *Service) Fresh(ctx context.Context) bool {
	freshAt := s.Sessions.GetInt64(ctx, "auth.freshAt")
	if freshAt == 0 {
		freshAt = s.Sessions.GetInt64(ctx, "auth.at")
	}
	return freshAt > 0 && time.Since(time.Unix(freshAt, 0)) < 15*time.Minute
}

func (s *Service) LogoutAll(ctx context.Context) error {
	id := s.UserID(ctx)
	if id == 0 {
		return ErrInvalidLogin
	}
	if _, err := s.garage.DB.ExecContext(ctx, "UPDATE users SET session_epoch = session_epoch + 1 WHERE id = ?", id); err != nil {
		return err
	}
	return s.Sessions.Destroy(ctx)
}
