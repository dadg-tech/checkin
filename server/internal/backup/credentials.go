package backup

import (
	"context"
	"fmt"

	"checkin/server/internal/domain"
)

func discardCredentials(ctx context.Context, db credentialStore) error {
	// A restored instance must wait for its own bot and worker to report.
	for _, table := range []string{"process_health", "sessions", "mcp_oauth_codes", "mcp_used_refresh", "mcp_tokens", "automation_tokens", "car_inbound_emails", "inbound_email_drafts", "mcp_cover_uploads", "dossier_shares", "annual_wrapped_snapshots", "calendar_feeds", "history_transfers", "sto_shares"} {
		exists, err := tableExists(ctx, db, table)
		if err != nil {
			return err
		}
		if !exists {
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
