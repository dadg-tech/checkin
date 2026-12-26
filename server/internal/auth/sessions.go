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
	err := s.garage.Database().QueryRowContext(ctx, "SELECT session_epoch, COALESCE(telegram_id, 0) FROM users WHERE id = ?", id).Scan(&epoch, &telegramID)
	return epoch, telegramID > 0 && telegramID == s.config.OwnerTelegramID, err
}

func (s *Service) refreshDeadline(ctx context.Context, now time.Time) error {
	const idle, lifetime = 7 * 24 * time.Hour, 30 * 24 * time.Hour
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
	if !admin && s.Sessions.Exists(ctx, "auth.adminAt") {
		s.Sessions.Remove(ctx, "auth.adminAt")
	}
	return s.refreshDeadline(ctx, time.Now())
}

// AdminRemaining is called only after the owner check. Garage activity and
// monitoring polls cannot extend the idle window or revive an expired grant.
func (s *Service) AdminRemaining(ctx context.Context, renew bool) time.Duration {
	const idle, lifetime = 30 * time.Minute, 12 * time.Hour
	now := time.Now()
	proof := time.Unix(s.Sessions.GetInt64(ctx, "auth.freshAt"), 0)
	last := time.Unix(s.Sessions.GetInt64(ctx, "auth.adminAt"), 0)
	remaining := proof.Add(lifetime).Sub(now)
	if remaining <= 0 || proof.After(now) || last.Before(proof) || last.After(now) || !now.Before(last.Add(idle)) {
		return 0
	}
	if !renew {
		return min(last.Add(idle).Sub(now), remaining)
	}
	if last.Unix() != now.Unix() {
		s.Sessions.Put(ctx, "auth.adminAt", now.Unix())
	}
	return min(idle, remaining)
}

func (s *Service) FreshWithin(ctx context.Context, window time.Duration) bool {
	freshAt := s.Sessions.GetInt64(ctx, "auth.freshAt")
	if freshAt == 0 {
		freshAt = s.Sessions.GetInt64(ctx, "auth.at")
	}
	return freshAt > 0 && time.Since(time.Unix(freshAt, 0)) < window
}

func (s *Service) Fresh(ctx context.Context) bool {
	return s.FreshWithin(ctx, 15*time.Minute)
}

// FreshForDADGLink requires a 5-minute login window for Mini App handoffs and
// hub-confirmed dual-proof links, matching DADG ID's step-up confirmation.
func (s *Service) FreshForDADGLink(ctx context.Context, handoff bool) bool {
	if handoff || s.dadgPrivateKeyConfigured() {
		return s.FreshWithin(ctx, 5*time.Minute)
	}
	return s.Fresh(ctx)
}

func (s *Service) LogoutAll(ctx context.Context) error {
	id := s.UserID(ctx)
	if id == 0 {
		return ErrInvalidLogin
	}
	if _, err := s.garage.Database().ExecContext(ctx, "UPDATE users SET session_epoch = session_epoch + 1 WHERE id = ?", id); err != nil {
		return err
	}
	return s.Sessions.Destroy(ctx)
}
