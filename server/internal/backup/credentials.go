package backup

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"

	"checkin/server/internal/domain"
)

func discardCredentials(ctx context.Context, db credentialStore) error {
	// A restored instance must wait for its own bot and worker to report.
	for _, table := range []string{"process_health", "sessions", "mcp_oauth_codes", "mcp_used_refresh", "mcp_tokens", "automation_tokens", "car_inbound_emails", "inbound_email_drafts", "mcp_cover_uploads", "dossier_shares", "annual_wrapped_snapshots", "calendar_feeds", "history_transfers", "car_transfer_offers", "sto_shares", "user_webhooks", "web_push_subscriptions", "push_vapid_keys"} {
		exists, err := tableExists(ctx, db, table)
		if err != nil {
			return err
		}
		if !exists {
			continue
		}
		if table == "car_transfer_offers" {
			rows, err := db.Database().QueryContext(ctx, "SELECT id FROM car_transfer_offers")
			if err != nil {
				return fmt.Errorf("%s: %w", table, err)
			}
			var ids []int64
			for rows.Next() {
				var id int64
				if err := rows.Scan(&id); err != nil {
					rows.Close()
					return fmt.Errorf("%s: %w", table, err)
				}
				ids = append(ids, id)
			}
			if err := errors.Join(rows.Err(), rows.Close()); err != nil {
				return fmt.Errorf("%s: %w", table, err)
			}
			now := domain.Timestamp()
			for _, id := range ids {
				digest := sha256.Sum256([]byte(fmt.Sprintf("backup-revoked:%d", id)))
				if _, err := db.Database().ExecContext(ctx, `
					UPDATE car_transfer_offers
					SET token_hash = ?,
					    status = CASE WHEN status = 'active' THEN 'revoked' ELSE status END,
					    revoked_at = CASE WHEN status = 'active' THEN COALESCE(revoked_at, ?) ELSE revoked_at END
					WHERE id = ?`, digest[:], now, id); err != nil {
					return fmt.Errorf("%s: %w", table, err)
				}
			}
			continue
		}
		query := "DELETE FROM " + table
		if table == "history_transfers" {
			query += " WHERE accepted_at IS NULL"
		}
		if _, err := db.Database().ExecContext(ctx, query); err != nil {
			return fmt.Errorf("%s: %w", table, err)
		}
	}

	// This table exists from the same migration as the user channel fields.
	channels, err := tableExists(ctx, db, "push_vapid_keys")
	if err != nil {
		return err
	}
	if channels {
		if _, err := db.Database().ExecContext(ctx, `UPDATE users SET notify_channel_web_push=0, notify_channel_ntfy=0,
			ntfy_server_url='', ntfy_topic='', ntfy_token_enc='', notify_channel_email=0, notify_email='', notify_email_verified_at=NULL,
			notify_email_verify_token_hash=NULL, notify_email_verify_expires_at=NULL, notify_email_verify_attempts=0`); err != nil {
			return fmt.Errorf("discard notification destinations: %w", err)
		}
	}

	for _, table := range []string{"car_members", "garage_members"} {
		exists, err := tableExists(ctx, db, table)
		if err != nil {
			return err
		}
		if !exists {
			continue
		}
		if _, err := db.Database().ExecContext(ctx, "UPDATE "+table+" SET revoked_at = ? WHERE revoked_at IS NULL", domain.Timestamp()); err != nil {
			return fmt.Errorf("%s: %w", table, err)
		}
	}

	for _, table := range []string{"beta_invites", "garage_member_invites"} {
		exists, err := tableExists(ctx, db, table)
		if err != nil {
			return err
		}
		if !exists {
			continue
		}
		var canRevoke bool
		if db.IsPostgres() {
			if err := db.Database().QueryRowContext(ctx, `
				SELECT EXISTS (
					SELECT 1 FROM information_schema.columns
					WHERE table_schema = current_schema() AND table_name = ? AND column_name = 'revoked_at'
				)`, table).Scan(&canRevoke); err != nil {
				return err
			}
		} else {
			if err := db.Database().QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM pragma_table_info(?) WHERE name = 'revoked_at')`, table).Scan(&canRevoke); err != nil {
				return err
			}
		}
		idExpr := "rowid"
		if db.IsPostgres() {
			idExpr = "CAST(id AS TEXT)"
		}
		if canRevoke {
			_, err = db.Database().ExecContext(ctx, "UPDATE "+table+" SET code = 'backup:' || "+idExpr+", revoked_at = CASE WHEN redeemed_at IS NULL THEN COALESCE(revoked_at, ?) END", domain.Timestamp())
		} else {
			if _, err = db.Database().ExecContext(ctx, "DELETE FROM "+table+" WHERE redeemed_at IS NULL"); err == nil {
				_, err = db.Database().ExecContext(ctx, "UPDATE "+table+" SET code = 'backup:' || "+idExpr)
			}
		}
		if err != nil {
			return fmt.Errorf("%s: %w", table, err)
		}
	}
	return nil
}
