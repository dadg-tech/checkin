package store

import (
	"context"
	"crypto/hmac"
	"database/sql"
	"errors"
	"time"

	"checkin/server/internal/domain"
)

var (
	ErrPushSubscriptionLimit = errors.New("web push subscription limit reached")
	ErrEmailVerificationRate = errors.New("email verification request rate limit")
	ErrEmailVerificationCode = errors.New("invalid or expired email verification code")
)

type NotificationConfig struct {
	State        domain.NotificationChannelsState
	TelegramID   int64
	NtfyTokenEnc string `json:"-"`
}

func (s *GarageRepo) NotificationConfig(ctx context.Context, id domain.UserID, now time.Time) (NotificationConfig, error) {
	var config NotificationConfig
	v := &config.State
	err := s.DB.QueryRowContext(ctx, `SELECT COALESCE(telegram_id,0), notify_channel_telegram, notify_channel_web_push,
		notify_channel_ntfy, notify_channel_email, ntfy_server_url, ntfy_topic, ntfy_token_enc,
		notify_email, notify_email_verified_at IS NOT NULL, COALESCE(notify_email_verify_expires_at > ?
		AND notify_email_verify_token_hash IS NOT NULL, FALSE)
		FROM users WHERE id=?`, now.Unix(), id).Scan(
		&config.TelegramID, &v.Telegram.Enabled, &v.WebPush.Enabled, &v.Ntfy.Enabled, &v.Email.Enabled,
		&v.Ntfy.ServerURL, &v.Ntfy.Topic, &config.NtfyTokenEnc, &v.Email.Address, &v.Email.Verified, &v.Email.PendingVerification)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	v.Ntfy.HasToken = config.NtfyTokenEnc != ""
	return config, err
}

func (s *GarageRepo) WebPushSubscriptions(ctx context.Context, id domain.UserID) ([]domain.WebPushSubscription, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT id, endpoint, p256dh, auth, device_label, created_at,
		last_success_at, last_error_at, failure_count FROM web_push_subscriptions WHERE user_id=? ORDER BY id`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var subs []domain.WebPushSubscription
	for rows.Next() {
		sub := domain.WebPushSubscription{UserID: id}
		if err := rows.Scan(&sub.ID, &sub.Endpoint, &sub.P256DH, &sub.Auth, &sub.DeviceLabel,
			&sub.CreatedAt, &sub.LastSuccessAt, &sub.LastErrorAt, &sub.FailureCount); err != nil {
			return nil, err
		}
		subs = append(subs, sub)
	}
	return subs, rows.Err()
}

func (s *GarageRepo) changeNotificationConfig(ctx context.Context, id domain.UserID, change func(*sql.Tx) error) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// Serialize account changes, including concurrent registrations at the device limit.
	result, err := tx.ExecContext(ctx, `UPDATE users SET updated_at=? WHERE id=?`, domain.Timestamp(), id)
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil || n != 1 {
		return errors.Join(ErrNotFound, err)
	}
	if err := change(tx); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `UPDATE reminder_schedule SET next_run_at=0, revision=revision+1
		WHERE car_id IN (SELECT id FROM cars WHERE user_id=?
			UNION SELECT car_id FROM car_members WHERE member_user_id=? AND revoked_at IS NULL)`, id, id)
	if err != nil {
		return err
	}
	return tx.Commit()
}

func (s *GarageRepo) PatchNotificationChannels(ctx context.Context, id domain.UserID, p domain.NotificationChannelsPatch) error {
	return s.changeNotificationConfig(ctx, id, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE users SET notify_channel_telegram=COALESCE(?,notify_channel_telegram),
			notify_channel_web_push=COALESCE(?,notify_channel_web_push), notify_channel_ntfy=COALESCE(?,notify_channel_ntfy),
			notify_channel_email=COALESCE(?,notify_channel_email) WHERE id=?`,
			optionalFlagInt(p.Telegram), optionalFlagInt(p.WebPush), optionalFlagInt(p.Ntfy), optionalFlagInt(p.Email), id)
		return err
	})
}

func (s *GarageRepo) SaveWebPushSubscription(ctx context.Context, sub domain.WebPushSubscription) error {
	return s.changeNotificationConfig(ctx, sub.UserID, func(tx *sql.Tx) error {
		var allowed bool
		err := tx.QueryRowContext(ctx, `SELECT COUNT(*) < 10 OR COALESCE(MAX(CASE WHEN endpoint=? THEN 1 ELSE 0 END),0)=1
			FROM web_push_subscriptions WHERE user_id=?`, sub.Endpoint, sub.UserID).Scan(&allowed)
		if err != nil {
			return err
		}
		if !allowed {
			return ErrPushSubscriptionLimit
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO web_push_subscriptions (user_id,endpoint,p256dh,auth,device_label,created_at)
			VALUES (?,?,?,?,?,?) ON CONFLICT (endpoint) DO UPDATE SET
			user_id=excluded.user_id,p256dh=excluded.p256dh,auth=excluded.auth,device_label=excluded.device_label,
			created_at=excluded.created_at,last_success_at=NULL,last_error_at=NULL,failure_count=0`,
			sub.UserID, sub.Endpoint, sub.P256DH, sub.Auth, sub.DeviceLabel, sub.CreatedAt)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `UPDATE users SET notify_channel_web_push=1 WHERE id=?`, sub.UserID)
		return err
	})
}

func (s *GarageRepo) DeleteWebPushSubscription(ctx context.Context, id domain.UserID, device int64) error {
	return s.changeNotificationConfig(ctx, id, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `DELETE FROM web_push_subscriptions WHERE user_id=? AND id=?`, id, device)
		return err
	})
}

func (s *GarageRepo) UnsubscribeWebPush(ctx context.Context, id domain.UserID, endpoint string) error {
	return s.changeNotificationConfig(ctx, id, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `DELETE FROM web_push_subscriptions WHERE user_id=? AND endpoint=?`, id, endpoint)
		return err
	})
}

func (s *GarageRepo) RenewWebPushSubscription(ctx context.Context, oldEndpoint string, sub domain.WebPushSubscription) error {
	return s.changeNotificationConfig(ctx, sub.UserID, func(tx *sql.Tx) error {
		// The unique constraint also protects against a concurrent registration
		// of the new endpoint by another account.
		err := requireOneOutboxRow(tx.ExecContext(ctx, `UPDATE web_push_subscriptions SET endpoint=?,p256dh=?,auth=?,
			last_success_at=NULL,last_error_at=NULL,failure_count=0 WHERE user_id=? AND endpoint=?
			AND NOT EXISTS (SELECT 1 FROM web_push_subscriptions WHERE endpoint=? AND endpoint<>?)`,
			sub.Endpoint, sub.P256DH, sub.Auth, sub.UserID, oldEndpoint, sub.Endpoint, oldEndpoint))
		if errors.Is(err, errOutboxConflict) || handoffUniqueViolation(err) {
			return ErrNotFound
		}
		return err
	})
}

func (s *GarageRepo) RecordWebPushResult(ctx context.Context, sub domain.WebPushSubscription, now string, success, gone bool) error {
	query := `UPDATE web_push_subscriptions SET last_error_at=?, failure_count=failure_count+1
		WHERE user_id=? AND id=? AND endpoint=? AND p256dh=? AND auth=?`
	args := []any{now, sub.UserID, sub.ID, sub.Endpoint, sub.P256DH, sub.Auth}
	if success {
		query = `UPDATE web_push_subscriptions SET last_success_at=?, failure_count=0
			WHERE user_id=? AND id=? AND endpoint=? AND p256dh=? AND auth=?`
	} else if gone {
		query = `DELETE FROM web_push_subscriptions WHERE user_id=? AND id=? AND endpoint=? AND p256dh=? AND auth=?`
		args = args[1:]
	}
	_, err := s.DB.ExecContext(ctx, query, args...)
	return err
}

func (s *GarageRepo) SaveNtfyConfig(ctx context.Context, id domain.UserID, serverURL, topic string, token *string, enabled *bool) error {
	return s.changeNotificationConfig(ctx, id, func(tx *sql.Tx) error {
		// The previous server's token must never be sent to a replacement server.
		_, err := tx.ExecContext(ctx, `UPDATE users SET ntfy_token_enc=COALESCE(?,CASE WHEN ntfy_server_url=? THEN ntfy_token_enc ELSE '' END),
			ntfy_server_url=?, ntfy_topic=?, notify_channel_ntfy=COALESCE(?,notify_channel_ntfy) WHERE id=?`,
			token, serverURL, serverURL, topic, optionalFlagInt(enabled), id)
		return err
	})
}

func (s *GarageRepo) RequestNotificationEmail(ctx context.Context, id domain.UserID, address, hash string, now time.Time) error {
	return s.changeNotificationConfig(ctx, id, func(tx *sql.Tx) error {
		result, err := tx.ExecContext(ctx, `UPDATE users SET notify_email=?, notify_email_verified_at=NULL, notify_channel_email=0,
			notify_email_verify_token_hash=?, notify_email_verify_expires_at=?, notify_email_verify_attempts=0
			WHERE id=? AND COALESCE(notify_email_verify_expires_at,0)<=?`,
			address, hash, now.Add(15*time.Minute).Unix(), id, now.Add(14*time.Minute).Unix())
		if err != nil {
			return err
		}
		if n, err := result.RowsAffected(); err != nil || n != 1 {
			return errors.Join(ErrEmailVerificationRate, err)
		}
		return nil
	})
}

func (s *GarageRepo) ConfirmNotificationEmail(ctx context.Context, id domain.UserID, hash string, now time.Time) error {
	var confirmed bool
	err := s.changeNotificationConfig(ctx, id, func(tx *sql.Tx) error {
		var storedHash string
		err := tx.QueryRowContext(ctx, `SELECT notify_email_verify_token_hash FROM users
			WHERE id=? AND notify_email_verify_token_hash IS NOT NULL AND notify_email_verify_expires_at>?`,
			id, now.Unix()).Scan(&storedHash)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrEmailVerificationCode
		}
		if err != nil {
			return err
		}
		confirmed = hmac.Equal([]byte(storedHash), []byte(hash))
		if confirmed {
			_, err = tx.ExecContext(ctx, `UPDATE users SET notify_email_verified_at=?,
				notify_channel_email=1, notify_email_verify_token_hash=NULL WHERE id=?`,
				now.UTC().Format(time.RFC3339Nano), id)
		} else {
			_, err = tx.ExecContext(ctx, `UPDATE users SET notify_email_verify_attempts=notify_email_verify_attempts+1,
				notify_email_verify_token_hash=CASE WHEN notify_email_verify_attempts>=4 THEN NULL
				ELSE notify_email_verify_token_hash END WHERE id=?`, id)
		}
		return err
	})
	if err == nil && !confirmed {
		return ErrEmailVerificationCode
	}
	return err
}

func (s *GarageRepo) DeleteNotificationEmail(ctx context.Context, id domain.UserID) error {
	return s.changeNotificationConfig(ctx, id, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE users SET notify_channel_email=0, notify_email='', notify_email_verified_at=NULL,
			notify_email_verify_token_hash=NULL WHERE id=?`, id)
		return err
	})
}

type NotificationKeys struct {
	PublicKey  string
	PrivateKey string `json:"-"`
	Subject    string
}

func (s *GarageRepo) LoadOrCreateNotificationKeys(ctx context.Context, generate func() (NotificationKeys, error)) (NotificationKeys, error) {
	var keys NotificationKeys
	load := func() error {
		return s.DB.QueryRowContext(ctx, `SELECT public_key, private_key, subject FROM push_vapid_keys WHERE id=1`).
			Scan(&keys.PublicKey, &keys.PrivateKey, &keys.Subject)
	}
	if err := load(); !errors.Is(err, sql.ErrNoRows) {
		return keys, err
	}
	candidate, err := generate()
	if err != nil {
		return keys, err
	}
	_, err = s.DB.ExecContext(ctx, `INSERT INTO push_vapid_keys (id,public_key,private_key,subject,created_at)
		VALUES (1,?,?,?,?) ON CONFLICT (id) DO NOTHING`,
		candidate.PublicKey, candidate.PrivateKey, candidate.Subject, domain.Timestamp())
	if err != nil {
		return keys, err
	}
	err = load()
	return keys, err
}
