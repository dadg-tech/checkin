package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/georgysavva/scany/v2/sqlscan"
)

// TransferOptions controls cross-database logical copy between SQLite and PostgreSQL.
type TransferOptions struct {
	// TruncateDestination clears destination tables before copying.
	TruncateDestination bool
	// IncludeSessions copies the sessions table when source and destination share
	// the same dialect. Cross-dialect transfers always skip ephemeral sessions.
	IncludeSessions bool
	// VerifyOnly skips writing and only compares row counts and expense totals.
	VerifyOnly bool
}

// TransferReport summarizes a completed logical database transfer or verification.
type TransferReport struct {
	TablesCopied        int
	RowsCopied          int64
	TableCounts         map[string]int64
	ExpensesTotalKopeck int64
}

// transferTableOrder lists all application base tables in parent-before-child
// foreign-key topological order. Circular car_issues.resolved_log_id ->
// service_logs.id is handled by staging NULL on insert and patching afterward.
var transferTableOrder = []string{
	// Root / standalone tables
	"users",
	"push_vapid_keys",
	"web_push_subscriptions",
	"dadg_link_handoffs",
	"dadg_link_confirmations",
	"dadg_link_proof_jtis",
	"dadg_oidc_transactions",
	"product_analytics_meta",
	"error_issues",
	"telegram_processed_messages",
	"miniapp_exchanges",
	"account_deletion_applied",
	"account_deletion_files",
	"pilot_recipients",
	"pilot_updates",
	// User-owned tables
	"dadg_identities",
	"cars",
	"user_webhooks",
	"webhook_deliveries",
	"fleet_profiles",
	"car_tax_profiles",
	"beta_invites",
	"privacy_consents",
	"club_votes",
	"club_service_reviews",
	"mcp_tokens",
	"mcp_oauth_codes",
	"mcp_used_refresh",
	"mcp_user_action_receipts",
	"retention_events",
	"product_analytics_events",
	"onboarding_events",
	"ai_usage_monthly",
	// Car-owned level 1
	"ai_call_metrics",
	"mcp_action_receipts",
	"receipt_expense_batches",
	"car_members",
	"car_family_budgets",
	"saved_places",
	"garage_member_invites",
	"car_passport_items",
	"car_market_watches",
	"car_inbound_emails",
	"car_cheat_sheets",
	"calendar_feeds",
	"car_recall_checks",
	"car_workshops",
	"car_telemetry_events",
	"telemetry_connectors",
	"bmw_club_consent",
	"dossier_shares",
	"annual_wrapped_snapshots",
	"history_transfers",
	"car_transfer_offers",
	"sto_shares",
	"csv_imports",
	"idempotency_receipts",
	"reminder_checks",
	"reminder_schedule",
	"reminder_outbox",
	"notification_channel_outbox",
	"car_recommendation_states",
	"monthly_report_deliveries",
	"weekly_digest_deliveries",
	"weather_trigger_deliveries",
	"missed_fuel_reminders",
	"ai_digest_insights",
	"part_candidates",
	"part_price_quotes",
	"part_cross_refs",
	"insurance_policies",
	"inspection_templates",
	"inspections",
	"symptoms",
	"symptom_attachments",
	"dtc_symptom_drafts",
	"scheduled_reminders",
	"expense_templates",
	"recurring_template_confirmations",
	"automation_tokens",
	"watch_submissions",
	"mcp_oauth_cars",
	"mcp_cover_uploads",
	"mcp_attachment_uploads",
	"mcp_imports",
	"record_archives",
	"record_audit",
	"retrofit_projects",
	"trips",
	"bank_imports",
	"bank_months",
	"maintenance_items",
	"reminder_deliveries",
	"reminder_snoozes",
	"expenses",
	"fuel_checkout_orders",
	"car_fines",
	"tire_sets",
	"tire_changeovers",
	"tire_tread_logs",
	"car_issues",
	"service_logs",
	"workshop_handoffs",
	"odometer_readings",
	"attachments",
	"mcp_attachment_previews",
	"mcp_import_rows",
	"inbound_email_drafts",
	"parking_sessions",
	"warranties",
	"supplies",
	"supply_uses",
	"installed_parts",
	"agreed_estimates",
	"service_log_payments",
	"pilot_additional_payments",
	"work_orders",
	"work_order_prices",
	"retrofit_project_expenses",
	"bank_operations",
	"telegram_intake_batches",
	"telegram_chat_state",
	"pilot_requests",
	"pilot_offers",
	"pilot_slots",
	"pilot_declines",
	"pilot_notifications",
	"expense_links",
	"incident_cases",
	"incident_case_files",
}

// tablesSeededByTriggers are tables where parent inserts fire triggers that
// pre-populate or mutate rows even when user triggers cannot be disabled.
var triggerMutatedTables = map[string]bool{
	"product_analytics_meta": true,
	"tire_sets":              true,
	"reminder_schedule":      true,
	"bank_months":            true,
	"pilot_notifications":    true,
}

// TransferDatabase copies all application tables from src into dst, preserving
// IDs, advancing PostgreSQL identity sequences, and verifying row counts and
// financial totals.
func TransferDatabase(ctx context.Context, src, dst *Store, opts TransferOptions) (TransferReport, error) {
	report := TransferReport{TableCounts: map[string]int64{}}

	srcTables, err := listBaseTables(ctx, src.DB, src.Dialect())
	if err != nil {
		return report, fmt.Errorf("list source tables: %w", err)
	}
	if !opts.VerifyOnly {
		if err := dst.Migrate(ctx); err != nil {
			return report, fmt.Errorf("migrate destination: %w", err)
		}
	}
	dstTables, err := listBaseTables(ctx, dst.DB, dst.Dialect())
	if err != nil {
		return report, fmt.Errorf("list destination tables: %w", err)
	}
	dstSet := make(map[string]bool, len(dstTables))
	for _, t := range dstTables {
		dstSet[t] = true
	}

	includeSessions := opts.IncludeSessions && src.Dialect() == dst.Dialect()
	ordered := orderTablesForTransfer(srcTables, dstSet, includeSessions)

	if opts.VerifyOnly {
		return verifyTransferQuery(ctx, src.DB, dst.DB, ordered)
	}

	srcTxOpts := &sql.TxOptions{ReadOnly: true}
	if src.IsPostgres() {
		srcTxOpts.Isolation = sql.LevelRepeatableRead
	}
	srcTx, err := src.DB.BeginTx(ctx, srcTxOpts)
	if err != nil {
		return report, fmt.Errorf("begin source snapshot: %w", err)
	}
	defer srcTx.Rollback()

	dstTx, err := dst.DB.BeginTx(ctx, nil)
	if err != nil {
		return report, fmt.Errorf("begin destination transaction: %w", err)
	}
	defer dstTx.Rollback()

	replicaMode := false
	if dst.IsPostgres() {
		// Use session_replication_role = 'replica' when the Postgres role allows it
		// so user triggers never fire during bulk copy. Fall back cleanly via
		// savepoint for non-superuser managed PaaS roles.
		if _, err := dstTx.ExecContext(ctx, "SAVEPOINT sp_replica_role"); err == nil {
			if _, err := dstTx.ExecContext(ctx, "SET LOCAL session_replication_role = 'replica'"); err == nil {
				replicaMode = true
				_, _ = dstTx.ExecContext(ctx, "RELEASE SAVEPOINT sp_replica_role")
			} else {
				_, _ = dstTx.ExecContext(ctx, "ROLLBACK TO SAVEPOINT sp_replica_role")
				_, _ = dstTx.ExecContext(ctx, "RELEASE SAVEPOINT sp_replica_role")
			}
		}
	}

	if opts.TruncateDestination {
		toClear := ordered
		if !includeSessions && dstSet["sessions"] {
			toClear = append(slices.Clone(ordered), "sessions")
		}
		if err := clearDestinationTables(ctx, dstTx, dst.Dialect(), toClear); err != nil {
			return report, fmt.Errorf("clear destination: %w", err)
		}
	} else {
		for _, table := range ordered {
			// product_analytics_meta is seeded with 1 singleton row by Migrate().
			if table == "product_analytics_meta" {
				continue
			}
			var n int64
			if err := dstTx.QueryRowContext(ctx, "SELECT COUNT(*) FROM "+transferQuoteIdent(table)).Scan(&n); err != nil {
				return report, fmt.Errorf("check destination table %s: %w", table, err)
			}
			if n != 0 {
				return report, fmt.Errorf("destination table %s is not empty (%d rows); pass --force or use a fresh database", table, n)
			}
		}
	}

	type deferredIssueLog struct {
		issueID       int64
		resolvedLogID int64
	}
	var deferredIssues []deferredIssueLog

	// Copy tables in topological order.
	for _, table := range ordered {
		cols, err := listTableColumns(ctx, srcTx, src.Dialect(), table)
		if err != nil {
			return report, fmt.Errorf("inspect columns for %s: %w", table, err)
		}
		if len(cols) == 0 {
			continue
		}
		// Clear migration-seeded singleton table and, when triggers are active
		// (SQLite or non-superuser Postgres), clear trigger-seeded rows before
		// loading the authoritative rows for those tables.
		if table == "product_analytics_meta" || (!replicaMode && triggerMutatedTables[table]) {
			if _, err := dstTx.ExecContext(ctx, "DELETE FROM "+transferQuoteIdent(table)); err != nil {
				return report, fmt.Errorf("reset trigger-seeded table %s: %w", table, err)
			}
		}

		// Self-referencing expenses (refund_of_expense_id) and pilot_requests
		// (pass_id): order by id ASC so referenced earlier rows land first.
		orderBy := ""
		if slices.Contains(cols, "id") {
			orderBy = " ORDER BY id ASC"
		}
		selectSQL := "SELECT " + joinQuoted(cols) + " FROM " + transferQuoteIdent(table) + orderBy
		rows, err := srcTx.QueryContext(ctx, selectSQL)
		if err != nil {
			return report, fmt.Errorf("read %s: %w", table, err)
		}

		placeholders := make([]string, len(cols))
		for i := range placeholders {
			placeholders[i] = "?"
		}
		insertSQL := "INSERT INTO " + transferQuoteIdent(table) + " (" + joinQuoted(cols) + ") VALUES (" + strings.Join(placeholders, ",") + ")"
		stmt, err := dstTx.PrepareContext(ctx, insertSQL)
		if err != nil {
			rows.Close()
			return report, fmt.Errorf("prepare insert for %s: %w", table, err)
		}

		resolvedIdx := -1
		idIdx := -1
		if table == "car_issues" && !replicaMode {
			resolvedIdx = slices.Index(cols, "resolved_log_id")
			idIdx = slices.Index(cols, "id")
		}

		rawVals := make([]any, len(cols))
		scanDest := make([]any, len(cols))
		for i := range scanDest {
			scanDest[i] = &rawVals[i]
		}
		var copied int64
		for rows.Next() {
			if err := rows.Scan(scanDest...); err != nil {
				stmt.Close()
				rows.Close()
				return report, fmt.Errorf("scan %s: %w", table, err)
			}
			insertVals := make([]any, len(cols))
			copy(insertVals, rawVals)
			if resolvedIdx >= 0 && idIdx >= 0 && insertVals[resolvedIdx] != nil {
				if issueID, ok := asInt64(insertVals[idIdx]); ok {
					if logID, ok := asInt64(insertVals[resolvedIdx]); ok {
						deferredIssues = append(deferredIssues, deferredIssueLog{issueID: issueID, resolvedLogID: logID})
						insertVals[resolvedIdx] = nil
					}
				}
			}
			if _, err := stmt.ExecContext(ctx, insertVals...); err != nil {
				stmt.Close()
				rows.Close()
				return report, fmt.Errorf("insert %s row %d: %w", table, copied+1, err)
			}
			copied++
		}
		closeErr := errors.Join(rows.Err(), rows.Close(), stmt.Close())
		if closeErr != nil {
			return report, fmt.Errorf("finish %s: %w", table, closeErr)
		}
		report.TablesCopied++
		report.RowsCopied += copied
		report.TableCounts[table] = copied
	}

	// Patch deferred circular car_issues.resolved_log_id references.
	for _, patch := range deferredIssues {
		if _, err := dstTx.ExecContext(ctx, "UPDATE car_issues SET resolved_log_id = ? WHERE id = ?", patch.resolvedLogID, patch.issueID); err != nil {
			return report, fmt.Errorf("patch car_issues.resolved_log_id for issue %d: %w", patch.issueID, err)
		}
	}

	// If triggers ran during non-replica copy, re-sync reminder_schedule,
	// bank_months, and pilot_notifications cleanly from source at the end so
	// intermediate inserts didn't perturb revisions or queue extra notifications.
	if !replicaMode {
		for _, table := range []string{"reminder_schedule", "bank_months", "pilot_notifications", "account_deletion_files"} {
			if !slices.Contains(ordered, table) {
				continue
			}
			if err := recopyTableExact(ctx, srcTx, src.Dialect(), dstTx, table); err != nil {
				return report, fmt.Errorf("resync %s: %w", table, err)
			}
		}
	}

	watermarks, err := readSequenceWatermarks(ctx, srcTx, src.Dialect(), ordered)
	if err != nil {
		return report, fmt.Errorf("read source sequence watermarks: %w", err)
	}

	if dst.IsPostgres() {
		if err := resetPostgresSequences(ctx, dstTx, ordered, watermarks); err != nil {
			return report, fmt.Errorf("reset postgres sequences: %w", err)
		}
	} else {
		if err := resetSQLiteSequences(ctx, dstTx, ordered, watermarks); err != nil {
			return report, fmt.Errorf("reset sqlite sequences: %w", err)
		}
	}

	verified, err := verifyTransferQuery(ctx, srcTx, dstTx, ordered)
	if err != nil {
		return report, err
	}

	if err := dstTx.Commit(); err != nil {
		return report, fmt.Errorf("commit destination transfer: %w", err)
	}
	if err := srcTx.Commit(); err != nil && !errors.Is(err, sql.ErrTxDone) {
		return report, err
	}

	report.ExpensesTotalKopeck = verified.ExpensesTotalKopeck
	return report, nil
}

func recopyTableExact(ctx context.Context, srcTx *sql.Tx, srcDialect Dialect, dstTx *sql.Tx, table string) error {
	cols, err := listTableColumns(ctx, srcTx, srcDialect, table)
	if err != nil || len(cols) == 0 {
		return err
	}
	if _, err := dstTx.ExecContext(ctx, "DELETE FROM "+transferQuoteIdent(table)); err != nil {
		return err
	}
	rows, err := srcTx.QueryContext(ctx, "SELECT "+joinQuoted(cols)+" FROM "+transferQuoteIdent(table))
	if err != nil {
		return err
	}
	placeholders := make([]string, len(cols))
	for i := range placeholders {
		placeholders[i] = "?"
	}
	stmt, err := dstTx.PrepareContext(ctx, "INSERT INTO "+transferQuoteIdent(table)+" ("+joinQuoted(cols)+") VALUES ("+strings.Join(placeholders, ",")+")")
	if err != nil {
		rows.Close()
		return err
	}
	vals := make([]any, len(cols))
	dest := make([]any, len(cols))
	for i := range dest {
		dest[i] = &vals[i]
	}
	for rows.Next() {
		if err := rows.Scan(dest...); err != nil {
			stmt.Close()
			rows.Close()
			return err
		}
		if _, err := stmt.ExecContext(ctx, vals...); err != nil {
			stmt.Close()
			rows.Close()
			return err
		}
	}
	return errors.Join(rows.Err(), rows.Close(), stmt.Close())
}

func verifyTransferQuery(ctx context.Context, srcQ, dstQ rowQuerier, tables []string) (TransferReport, error) {
	report := TransferReport{TableCounts: make(map[string]int64, len(tables))}
	for _, table := range tables {
		var srcCount, dstCount int64
		if err := srcQ.QueryRowContext(ctx, "SELECT COUNT(*) FROM "+transferQuoteIdent(table)).Scan(&srcCount); err != nil {
			return report, fmt.Errorf("verify source count for %s: %w", table, err)
		}
		if err := dstQ.QueryRowContext(ctx, "SELECT COUNT(*) FROM "+transferQuoteIdent(table)).Scan(&dstCount); err != nil {
			return report, fmt.Errorf("verify destination count for %s: %w", table, err)
		}
		if srcCount != dstCount {
			return report, fmt.Errorf("row count mismatch in %s: source=%d destination=%d", table, srcCount, dstCount)
		}
		report.TablesCopied++
		report.RowsCopied += dstCount
		report.TableCounts[table] = dstCount
	}
	if slices.Contains(tables, "expenses") {
		var srcSum, dstSum int64
		if err := srcQ.QueryRowContext(ctx, "SELECT COALESCE(SUM(amount_kopecks), 0) FROM expenses").Scan(&srcSum); err != nil {
			return report, fmt.Errorf("verify source expense sum: %w", err)
		}
		if err := dstQ.QueryRowContext(ctx, "SELECT COALESCE(SUM(amount_kopecks), 0) FROM expenses").Scan(&dstSum); err != nil {
			return report, fmt.Errorf("verify destination expense sum: %w", err)
		}
		if srcSum != dstSum {
			return report, fmt.Errorf("expense amount_kopecks sum mismatch: source=%d destination=%d", srcSum, dstSum)
		}
		report.ExpensesTotalKopeck = dstSum
	}
	return report, nil
}

type sequenceWatermarkRow struct {
	Table string `db:"table_name"`
	Seq   int64  `db:"seq"`
}

type identityColumnRow struct {
	Table  string `db:"table_name"`
	Column string `db:"column_name"`
}

func readSequenceWatermarks(ctx context.Context, tx *sql.Tx, dialect Dialect, tables []string) (map[string]int64, error) {
	allowed := make(map[string]bool, len(tables))
	for _, t := range tables {
		allowed[t] = true
	}
	watermarks := make(map[string]int64)
	if dialect == DialectPostgres {
		rows, err := tx.QueryContext(ctx, `
			SELECT c.table_name AS table_name, s.last_value AS seq
			FROM information_schema.columns c
			JOIN pg_sequences s
			  ON s.schemaname = c.table_schema
			 AND to_regclass(quote_ident(s.schemaname) || '.' || quote_ident(s.sequencename))
			   = to_regclass(pg_get_serial_sequence(quote_ident(c.table_schema) || '.' || quote_ident(c.table_name), c.column_name))
			WHERE c.table_schema = current_schema()
			  AND c.is_identity = 'YES'
			  AND s.last_value IS NOT NULL`)
		if err != nil {
			return nil, err
		}
		scanner := sqlscan.NewRowScanner(rows)
		for rows.Next() {
			var row sequenceWatermarkRow
			if err := scanner.Scan(&row); err != nil {
				rows.Close()
				return nil, err
			}
			if allowed[row.Table] && row.Seq > watermarks[row.Table] {
				watermarks[row.Table] = row.Seq
			}
		}
		return watermarks, errors.Join(rows.Err(), rows.Close())
	}

	var hasSeqTable int
	if err := tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name = 'sqlite_sequence'").Scan(&hasSeqTable); err != nil {
		return nil, err
	}
	if hasSeqTable == 0 {
		return watermarks, nil
	}
	rows, err := tx.QueryContext(ctx, "SELECT name AS table_name, seq AS seq FROM sqlite_sequence")
	if err != nil {
		return nil, err
	}
	scanner := sqlscan.NewRowScanner(rows)
	for rows.Next() {
		var row sequenceWatermarkRow
		if err := scanner.Scan(&row); err != nil {
			rows.Close()
			return nil, err
		}
		if allowed[row.Table] && row.Seq > watermarks[row.Table] {
			watermarks[row.Table] = row.Seq
		}
	}
	return watermarks, errors.Join(rows.Err(), rows.Close())
}

func resetPostgresSequences(ctx context.Context, tx *sql.Tx, tables []string, watermarks map[string]int64) error {
	allowed := make(map[string]bool, len(tables))
	for _, t := range tables {
		allowed[t] = true
	}
	rows, err := tx.QueryContext(ctx, `
		SELECT table_name AS table_name, column_name AS column_name
		FROM information_schema.columns
		WHERE table_schema = current_schema() AND is_identity = 'YES'
		ORDER BY table_name, ordinal_position`)
	if err != nil {
		return fmt.Errorf("list identity columns: %w", err)
	}
	var idCols []identityColumnRow
	scanner := sqlscan.NewRowScanner(rows)
	for rows.Next() {
		var c identityColumnRow
		if err := scanner.Scan(&c); err != nil {
			rows.Close()
			return err
		}
		if allowed[c.Table] {
			idCols = append(idCols, c)
		}
	}
	if err := errors.Join(rows.Err(), rows.Close()); err != nil {
		return err
	}
	for _, c := range idCols {
		var seq sql.NullString
		if err := tx.QueryRowContext(ctx, "SELECT pg_get_serial_sequence(?, ?)", c.Table, c.Column).Scan(&seq); err != nil {
			return fmt.Errorf("lookup sequence for %s.%s: %w", c.Table, c.Column, err)
		}
		if !seq.Valid || seq.String == "" {
			continue
		}
		var maxID sql.NullInt64
		if err := tx.QueryRowContext(ctx, "SELECT MAX("+transferQuoteIdent(c.Column)+") FROM "+transferQuoteIdent(c.Table)).Scan(&maxID); err != nil {
			return fmt.Errorf("max %s for %s: %w", c.Column, c.Table, err)
		}
		target := watermarks[c.Table]
		if maxID.Valid && maxID.Int64 > target {
			target = maxID.Int64
		}
		if target > 0 {
			if _, err := tx.ExecContext(ctx, "SELECT setval(?, ?, true)", seq.String, target); err != nil {
				return fmt.Errorf("setval %s: %w", seq.String, err)
			}
		} else {
			if _, err := tx.ExecContext(ctx, "SELECT setval(?, 1, false)", seq.String); err != nil {
				return fmt.Errorf("setval %s: %w", seq.String, err)
			}
		}
	}
	return nil
}

func resetSQLiteSequences(ctx context.Context, tx *sql.Tx, tables []string, watermarks map[string]int64) error {
	if len(watermarks) == 0 {
		return nil
	}
	var hasSeqTable int
	if err := tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name = 'sqlite_sequence'").Scan(&hasSeqTable); err != nil {
		return err
	}
	if hasSeqTable == 0 {
		return nil
	}
	for _, table := range tables {
		wm := watermarks[table]
		if wm <= 0 {
			continue
		}
		var ddl sql.NullString
		if err := tx.QueryRowContext(ctx, "SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = ?", table).Scan(&ddl); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				continue
			}
			return fmt.Errorf("inspect sqlite table %s: %w", table, err)
		}
		if !ddl.Valid || !strings.Contains(strings.ToUpper(ddl.String), "AUTOINCREMENT") {
			continue
		}
		res, err := tx.ExecContext(ctx, "UPDATE sqlite_sequence SET seq = CASE WHEN seq < ? THEN ? ELSE seq END WHERE name = ?", wm, wm, table)
		if err != nil {
			return fmt.Errorf("update sqlite_sequence for %s: %w", table, err)
		}
		affected, err := res.RowsAffected()
		if err != nil {
			return fmt.Errorf("sqlite_sequence rows affected for %s: %w", table, err)
		}
		if affected == 0 {
			if _, err := tx.ExecContext(ctx, "INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)", table, wm); err != nil {
				return fmt.Errorf("insert sqlite_sequence for %s: %w", table, err)
			}
		}
	}
	return nil
}

func clearDestinationTables(ctx context.Context, tx *sql.Tx, dialect Dialect, tables []string) error {
	if dialect == DialectPostgres {
		quoted := make([]string, len(tables))
		for i, t := range tables {
			quoted[i] = transferQuoteIdent(t)
		}
		if len(quoted) > 0 {
			_, err := tx.ExecContext(ctx, "TRUNCATE TABLE "+strings.Join(quoted, ", ")+" RESTART IDENTITY CASCADE")
			return err
		}
		return nil
	}
	for i := len(tables) - 1; i >= 0; i-- {
		if _, err := tx.ExecContext(ctx, "DELETE FROM "+transferQuoteIdent(tables[i])); err != nil {
			return err
		}
	}
	return nil
}

// exportToSQLiteSnapshot exports a PostgreSQL store into an atomic, consistent
// SQLite snapshot at outPath so existing v2 encrypted backup archives stay
// portable across SQLite and PostgreSQL instances.
func (s *storeCore) exportToSQLiteSnapshot(ctx context.Context, outPath string) error {
	dir, err := os.MkdirTemp(filepath.Dir(outPath), ".checkin-backup-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)

	stagePath := filepath.Join(dir, "stage.sqlite")
	stage, err := openSQLite(ctx, stagePath, false)
	if err != nil {
		return err
	}
	if _, err := stage.DB.ExecContext(ctx, "PRAGMA synchronous = OFF; PRAGMA temp_store = MEMORY;"); err != nil {
		_ = stage.Close()
		return err
	}
	if _, err := TransferDatabase(ctx, s.owner, stage, TransferOptions{}); err != nil {
		_ = stage.Close()
		return err
	}
	snapshot := filepath.Join(dir, "snapshot.sqlite")
	if _, err := stage.DB.ExecContext(ctx, "VACUUM INTO ?", snapshot); err != nil {
		_ = stage.Close()
		return err
	}
	if err := stage.Close(); err != nil {
		return err
	}
	if err := os.Chmod(snapshot, 0600); err != nil {
		return err
	}
	return os.Link(snapshot, outPath)
}

func orderTablesForTransfer(srcTables []string, dstSet map[string]bool, includeSessions bool) []string {
	srcSet := make(map[string]bool, len(srcTables))
	for _, t := range srcTables {
		srcSet[t] = true
	}
	var ordered []string
	seen := make(map[string]bool, len(srcTables))
	for _, t := range transferTableOrder {
		if srcSet[t] && dstSet[t] {
			ordered = append(ordered, t)
			seen[t] = true
		}
	}
	for _, t := range srcTables {
		if seen[t] || !dstSet[t] {
			continue
		}
		if t == "process_health" || (t == "sessions" && !includeSessions) {
			continue
		}
		ordered = append(ordered, t)
		seen[t] = true
	}
	return ordered
}

func listBaseTables(ctx context.Context, db *sql.DB, dialect Dialect) ([]string, error) {
	var query string
	if dialect == DialectPostgres {
		query = `SELECT table_name FROM information_schema.tables
			WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'
			  AND table_name <> 'goose_db_version'
			ORDER BY table_name`
	} else {
		query = `SELECT name FROM sqlite_schema
			WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'goose_db_version'
			ORDER BY name`
	}
	rows, err := db.QueryContext(ctx, query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var tables []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, err
		}
		tables = append(tables, name)
	}
	return tables, rows.Err()
}

func listTableColumns(ctx context.Context, tx *sql.Tx, dialect Dialect, table string) ([]string, error) {
	var rows *sql.Rows
	var err error
	if dialect == DialectPostgres {
		rows, err = tx.QueryContext(ctx, `
			SELECT column_name FROM information_schema.columns
			WHERE table_schema = current_schema() AND table_name = ?
			ORDER BY ordinal_position`, table)
	} else {
		rows, err = tx.QueryContext(ctx, "SELECT name FROM pragma_table_info(?) ORDER BY cid", table)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var cols []string
	for rows.Next() {
		var col string
		if err := rows.Scan(&col); err != nil {
			return nil, err
		}
		cols = append(cols, col)
	}
	return cols, rows.Err()
}

func transferQuoteIdent(ident string) string {
	return `"` + strings.ReplaceAll(ident, `"`, `""`) + `"`
}

func joinQuoted(cols []string) string {
	quoted := make([]string, len(cols))
	for i, c := range cols {
		quoted[i] = transferQuoteIdent(c)
	}
	return strings.Join(quoted, ", ")
}

func asInt64(v any) (int64, bool) {
	switch x := v.(type) {
	case int64:
		return x, true
	case int32:
		return int64(x), true
	case int:
		return int64(x), true
	default:
		return 0, false
	}
}
