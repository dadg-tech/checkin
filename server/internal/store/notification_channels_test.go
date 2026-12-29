package store

import (
	"errors"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestNotificationChannelMigrationAndStore(t *testing.T) {
	db, provider := migrationDB(t, 146)
	ctx := t.Context()
	if _, err := provider.DownTo(ctx, 146); err != nil {
		t.Fatal(err)
	}
	local := migrationCar(t, db, domain.LocalAccountID)
	owner := migrationCar(t, db, 102)
	migrationExec(t, db, `INSERT INTO reminder_outbox (car_id,dedup_key,state,attempt,telegram_message_id)
		VALUES (?,'legacy','sent','saved',123)`, owner.scope.CarID)
	if _, err := provider.Up(ctx); err != nil {
		t.Fatal(err)
	}
	if id := migrationValue[int64](t, db, `SELECT telegram_message_id FROM reminder_outbox
		WHERE car_id=? AND dedup_key='legacy'`, owner.scope.CarID); id != 123 {
		t.Fatalf("legacy delivery ID = %d", id)
	}
	migrationExec(t, db, `INSERT INTO reminder_outbox (car_id,dedup_key,state,attempt)
		VALUES (?,'legacy','pending','older-binary')
		ON CONFLICT (car_id,dedup_key) DO UPDATE SET attempt=excluded.attempt`, owner.scope.CarID)
	migrationExec(t, db, `INSERT INTO notification_channel_outbox (car_id,dedup_key,channel,state,attempt)
		VALUES (?,'legacy','ntfy','sent','saved')`, owner.scope.CarID)

	id := local.scope.UserID
	now := time.Now()
	cfg, err := db.NotificationConfig(ctx, id, now)
	if err != nil || !cfg.State.Telegram.Enabled || cfg.State.WebPush.Enabled || cfg.State.Ntfy.Enabled || cfg.State.Email.Enabled {
		t.Fatalf("wrong defaults after migration: %v", err)
	}
	checkDue := func(expected bool) {
		t.Helper()
		jobs, err := db.DueReminderJobs(ctx, now)
		if err != nil {
			t.Fatal(err)
		}
		for _, job := range jobs {
			if job.Scope.UserID == id {
				if !expected {
					t.Fatal("local account scheduled without a ready channel")
				}
				return
			}
		}
		if expected {
			t.Fatal("local account with a ready channel was not scheduled")
		}
	}
	checkDue(false)
	if err := db.RequestNotificationEmail(ctx, id, "driver@example.com", "valid-code-hash", now); err != nil {
		t.Fatal(err)
	}
	if err := db.RequestNotificationEmail(ctx, id, "other@example.com", "other-code-hash", now); !errors.Is(err, ErrEmailVerificationRate) {
		t.Fatalf("rate limit: %v", err)
	}
	checkDue(false)
	if err := db.ConfirmNotificationEmail(ctx, id, "bad-code-hash", now); !errors.Is(err, ErrEmailVerificationCode) {
		t.Fatalf("invalid code: %v", err)
	}
	if err := db.ConfirmNotificationEmail(ctx, id, "valid-code-hash", now); err != nil {
		t.Fatal(err)
	}
	checkDue(true)
	if err := db.ConfirmNotificationEmail(ctx, id, "valid-code-hash", now); !errors.Is(err, ErrEmailVerificationCode) {
		t.Fatalf("code replay: %v", err)
	}
	if err := db.DeleteNotificationEmail(ctx, id); err != nil {
		t.Fatal(err)
	}
	checkDue(false)

	sub := domain.WebPushSubscription{UserID: id, Endpoint: "https://push.example/device", P256DH: "key", Auth: "auth",
		DeviceLabel: "browser", CreatedAt: domain.Timestamp()}
	if err := db.SaveWebPushSubscription(ctx, sub); err != nil {
		t.Fatal(err)
	}
	checkDue(true)
	sub.DeviceLabel = "new label"
	if err := db.SaveWebPushSubscription(ctx, sub); err != nil {
		t.Fatal(err)
	}
	subs, err := db.WebPushSubscriptions(ctx, id)
	if err != nil || len(subs) != 1 || subs[0].DeviceLabel != sub.DeviceLabel {
		t.Fatalf("upserted subscriptions=%d, err=%v", len(subs), err)
	}
	if err := db.DeleteWebPushSubscription(ctx, owner.scope.UserID, subs[0].ID); err != nil {
		t.Fatal(err)
	}
	checkDue(true)
	if err := db.DeleteWebPushSubscription(ctx, id, subs[0].ID); err != nil {
		t.Fatal(err)
	}
	checkDue(false)
	if _, err := provider.DownTo(ctx, 146); err != nil {
		t.Fatal(err)
	}
	if attempt := migrationValue[string](t, db, `SELECT attempt FROM reminder_outbox WHERE car_id=? AND dedup_key='legacy'`,
		owner.scope.CarID); attempt != "older-binary" {
		t.Fatalf("rollback changed legacy attempt to %q", attempt)
	}
}
