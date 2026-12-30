package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/accountdeletion"
	"checkin/server/internal/uploads"

	"github.com/alexedwards/scs/v2"
)

type DeletionReport struct {
	AccountsRemoved int `json:"accountsRemoved"`
	FilesRemoved    int `json:"filesRemoved"`
	FilesPending    int `json:"filesPending"`
}

// ApplyAccountDeletions runs with exclusive access to the database and uploads.
func (s *OpsRepo) ApplyAccountDeletions(ctx context.Context, registry *accountdeletion.Registry, uploadDir string) (DeletionReport, error) {
	var report DeletionReport
	if registry != nil && len(registry.Entries) > 0 && !s.IsPostgres() {
		if _, err := s.DB.ExecContext(ctx, "PRAGMA secure_delete=ON"); err != nil {
			return report, err
		}
	}
	removed, err := s.purgeAccounts(ctx, registry, uploadDir)
	if err != nil {
		return report, err
	}
	report.AccountsRemoved = removed
	report.FilesRemoved, report.FilesPending, err = s.retryAccountFiles(ctx, uploads.NewLocal(uploadDir))
	return report, err
}

func (s *OpsRepo) RequireDeletionRegistry(ctx context.Context, registry *accountdeletion.Registry) error {
	return requireDeletionRegistry(ctx, s.DB, registry)
}

func requireDeletionRegistry(ctx context.Context, db rowsQuerier, registry *accountdeletion.Registry) error {
	applied, err := scanColumn[string](ctx, db, "SELECT digest FROM account_deletion_applied")
	if err != nil {
		return err
	}
	for _, digest := range applied {
		if registry == nil || registry.Entries[digest].IsZero() {
			return errors.New("current deletion registry is missing or older than the database")
		}
	}
	return nil
}

// DADGDeletionDigest returns the registry entry for the account behind a DADG ID subject.
// A linked Telegram ID wins: older backups can hold the account from before the link.
func (s *OpsRepo) DADGDeletionDigest(ctx context.Context, registry *accountdeletion.Registry, subject string) (string, error) {
	type identity struct {
		issuer     string
		userID     int64
		telegramID sql.NullInt64
	}
	matches, err := queryItems(ctx, s.DB, func(row scanner) (identity, error) {
		var found identity
		err := row.Scan(&found.issuer, &found.userID, &found.telegramID)
		return found, err
	}, `
		SELECT d.issuer, d.user_id, u.telegram_id
		FROM dadg_identities d JOIN users u ON u.id = d.user_id WHERE d.subject = ?`, subject)
	if err != nil {
		return "", err
	}
	if len(matches) == 0 {
		return "", errors.New("no account uses this DADG ID")
	}
	if len(matches) > 1 {
		return "", errors.New("several accounts use this DADG ID subject with different issuers")
	}
	if telegramID := matches[0].telegramID; telegramID.Valid {
		return registry.Digest(telegramID.Int64), nil
	}
	return registry.DigestDADG(matches[0].issuer, subject), nil
}

func (s *OpsRepo) RequireClaimedLegacyGarage(ctx context.Context) error {
	return requireClaimedLegacyGarage(ctx, s.DB)
}

func requireClaimedLegacyGarage(ctx context.Context, db rowQuerier) error {
	var unclaimed bool
	err := db.QueryRowContext(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM users u
			WHERE u.telegram_id IS NULL
			  AND NOT EXISTS (SELECT 1 FROM dadg_identities d WHERE d.user_id = u.id)
		)`).Scan(&unclaimed)
	if err != nil && strings.Contains(err.Error(), "dadg_identities") {
		err = db.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM users WHERE telegram_id IS NULL)").Scan(&unclaimed)
	}
	if err != nil {
		return err
	}
	if unclaimed {
		return errors.New("cannot apply deletions to an unclaimed legacy garage")
	}
	return nil
}

func (s *storeCore) purgeAccounts(ctx context.Context, registry *accountdeletion.Registry, uploads string) (int, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()

	if err := requireDeletionRegistry(ctx, tx, registry); err != nil {
		return 0, err
	}
	if registry == nil || len(registry.Entries) == 0 {
		return 0, tx.Commit()
	}

	if err := requireClaimedLegacyGarage(ctx, tx); err != nil {
		return 0, err
	}

	ids, err := scanColumn[int64](ctx, tx, `
		SELECT telegram_id FROM users WHERE telegram_id IS NOT NULL
		UNION SELECT chat_id FROM telegram_chat_state
		UNION SELECT chat_id FROM telegram_intake_batches
		UNION SELECT chat_id FROM telegram_processed_messages
		UNION SELECT telegram_id FROM pilot_recipients
		UNION SELECT legacy_owner_id FROM mcp_tokens WHERE legacy_owner_id IS NOT NULL`)
	if err != nil {
		return 0, err
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	removedUsers := make(map[int64]bool)
	preservedTelegrams := make(map[int64]bool)
	for _, telegramID := range ids {
		if telegramID <= 0 {
			continue
		}
		confirmedAt, registered := registry.Entries[registry.Digest(telegramID)]
		if !registered {
			continue
		}
		var userID int64
		var createdRaw string
		err := tx.QueryRowContext(ctx, "SELECT id, created_at FROM users WHERE telegram_id = ?", telegramID).Scan(&userID, &createdRaw)
		found := err == nil
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return 0, err
		}
		if found {
			createdAt, err := parseAccountTimestamp(createdRaw)
			if err != nil {
				return 0, err
			}
			if createdAt.After(confirmedAt) {
				preservedTelegrams[telegramID] = true
				if err := removeStaleOrphans(ctx, tx, uploads, telegramID, userID, confirmedAt); err != nil {
					return 0, err
				}
				continue
			}
			if err := removeAccount(ctx, tx, uploads, telegramID, userID); err != nil {
				return 0, err
			}
			removedUsers[userID] = true
			continue
		}
		if err := removeOrphans(ctx, tx, uploads, telegramID, confirmedAt); err != nil {
			return 0, err
		}
	}
	if err := removeDADGAccounts(ctx, tx, registry, uploads, removedUsers); err != nil {
		return 0, err
	}
	// Deleting a user clears actor_user_id but not the name copied next to it.
	if _, err := tx.ExecContext(ctx, `
		UPDATE record_audit SET actor_display_name = ''
		WHERE actor_user_id IS NULL AND actor_display_name <> ''`); err != nil {
		return 0, fmt.Errorf("clear deleted author names: %w", err)
	}
	if err := purgeAccountSessions(ctx, tx, registry, removedUsers, preservedTelegrams); err != nil {
		return 0, err
	}
	for digest := range registry.Entries {
		if _, err := tx.ExecContext(ctx, "INSERT INTO account_deletion_applied VALUES (?) ON CONFLICT DO NOTHING", digest); err != nil {
			return 0, err
		}
	}
	return len(removedUsers), tx.Commit()
}

// removeDADGAccounts covers accounts without a Telegram ID. Accounts with one are
// registered by it, so a DADG ID linked again after a deletion stays untouched.
func removeDADGAccounts(ctx context.Context, tx *sql.Tx, registry *accountdeletion.Registry, uploads string, removed map[int64]bool) error {
	type identity struct {
		issuer, subject, createdAt string
		userID                     int64
	}
	identities, err := queryItems(ctx, tx, func(row scanner) (identity, error) {
		var found identity
		err := row.Scan(&found.issuer, &found.subject, &found.userID, &found.createdAt)
		return found, err
	}, `
		SELECT d.issuer, d.subject, u.id, u.created_at
		FROM dadg_identities d JOIN users u ON u.id = d.user_id
		WHERE u.telegram_id IS NULL ORDER BY u.id, d.issuer`)
	if err != nil {
		return err
	}
	for _, account := range identities {
		confirmedAt, registered := registry.Entries[registry.DigestDADG(account.issuer, account.subject)]
		if !registered || removed[account.userID] {
			continue
		}
		createdAt, err := parseAccountTimestamp(account.createdAt)
		if err != nil {
			return err
		}
		if createdAt.After(confirmedAt) {
			continue
		}
		if err := removeAccount(ctx, tx, uploads, 0, account.userID); err != nil {
			return err
		}
		removed[account.userID] = true
	}
	return nil
}

func parseAccountTimestamp(raw string) (time.Time, error) {
	value := strings.TrimSpace(raw)
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02 15:04:05.999999999", "2006-01-02 15:04:05"} {
		if parsed, err := time.Parse(layout, value); err == nil {
			return parsed.UTC(), nil
		}
	}
	return time.Time{}, fmt.Errorf("parse account timestamp %q", raw)
}

// removeOrphans erases rows for a deleted Telegram ID when no account row exists.
func removeOrphans(ctx context.Context, tx *sql.Tx, uploads string, telegramID int64, confirmedAt time.Time) error {
	if err := removeTelegramChatState(ctx, tx, uploads, telegramID, 0, confirmedAt); err != nil {
		return err
	}
	if err := removeIntakeBatches(ctx, tx, telegramID, 0, confirmedAt); err != nil {
		return err
	}
	for _, stmt := range []struct {
		query string
		args  []any
	}{
		{"DELETE FROM telegram_processed_messages WHERE chat_id = ?", []any{telegramID}},
		{"DELETE FROM pilot_recipients WHERE telegram_id = ?", []any{telegramID}},
		{"DELETE FROM mcp_tokens WHERE legacy_owner_id = ? AND created_at <= ?", []any{telegramID, confirmedAt.Unix()}},
	} {
		if _, err := tx.ExecContext(ctx, stmt.query, stmt.args...); err != nil {
			return fmt.Errorf("delete orphan account records: %w", err)
		}
	}
	return nil
}

// removeStaleOrphans erases pre-deletion leftover rows without touching the
// recreated account (created_at > confirmed_at) or its current data.
func removeStaleOrphans(ctx context.Context, tx *sql.Tx, uploads string, telegramID, userID int64, confirmedAt time.Time) error {
	if err := removeTelegramChatState(ctx, tx, uploads, telegramID, userID, confirmedAt); err != nil {
		return err
	}
	if err := removeIntakeBatches(ctx, tx, telegramID, userID, confirmedAt); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM mcp_tokens WHERE legacy_owner_id = ? AND created_at <= ?", telegramID, confirmedAt.Unix()); err != nil {
		return fmt.Errorf("delete stale account tokens: %w", err)
	}
	return nil
}

func removeTelegramChatState(ctx context.Context, tx *sql.Tx, uploads string, telegramID, keepUserID int64, confirmedAt time.Time) error {
	rows, err := tx.QueryContext(ctx, "SELECT chat_id, user_id, pending_file_path, updated_at FROM telegram_chat_state WHERE chat_id = ?", telegramID)
	if err != nil {
		return err
	}
	var remove []int64
	var files []string
	for rows.Next() {
		var chatID int64
		var userID sql.NullInt64
		var pending sql.NullString
		var updatedRaw string
		if err := rows.Scan(&chatID, &userID, &pending, &updatedRaw); err != nil {
			rows.Close()
			return err
		}
		if keepUserID != 0 && userID.Valid && userID.Int64 == keepUserID {
			continue
		}
		updatedAt, err := parseAccountTimestamp(updatedRaw)
		if err != nil {
			rows.Close()
			return err
		}
		if updatedAt.After(confirmedAt) {
			continue
		}
		remove = append(remove, chatID)
		if pending.Valid && pending.String != "" {
			files = append(files, pending.String)
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()
	for _, path := range files {
		if _, err := tx.ExecContext(ctx, "INSERT INTO account_deletion_files VALUES (?) ON CONFLICT DO NOTHING", path); err != nil {
			return err
		}
	}
	for _, chatID := range remove {
		if _, err := tx.ExecContext(ctx, "DELETE FROM telegram_chat_state WHERE chat_id = ?", chatID); err != nil {
			return fmt.Errorf("delete stale telegram state: %w", err)
		}
	}
	return nil
}

func removeIntakeBatches(ctx context.Context, tx *sql.Tx, telegramID, keepUserID int64, confirmedAt time.Time) error {
	rows, err := tx.QueryContext(ctx, `
		SELECT b.id, b.created_at, c.user_id
		FROM telegram_intake_batches AS b
		LEFT JOIN cars AS c ON c.id = b.car_id
		WHERE b.chat_id = ?`, telegramID)
	if err != nil {
		return err
	}
	var remove []int64
	for rows.Next() {
		var id int64
		var ownerID sql.NullInt64
		var createdRaw string
		if err := rows.Scan(&id, &createdRaw, &ownerID); err != nil {
			rows.Close()
			return err
		}
		if keepUserID != 0 && ownerID.Valid && ownerID.Int64 == keepUserID {
			continue
		}
		createdAt, err := parseAccountTimestamp(createdRaw)
		if err != nil {
			rows.Close()
			return err
		}
		if createdAt.After(confirmedAt) {
			continue
		}
		remove = append(remove, id)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()
	for _, id := range remove {
		if _, err := tx.ExecContext(ctx, "DELETE FROM telegram_intake_batches WHERE id = ?", id); err != nil {
			return fmt.Errorf("delete stale telegram intake batch: %w", err)
		}
	}
	return nil
}

// removeAccount takes telegramID 0 for an account without one. No stored chat uses it.
func removeAccount(ctx context.Context, tx *sql.Tx, uploads string, telegramID, userID int64) error {
	_, err := tx.ExecContext(ctx, `
		INSERT INTO account_deletion_files
		SELECT path FROM (
			SELECT photo_path AS path FROM cars WHERE user_id = ?1
			UNION SELECT file_path FROM attachments WHERE car_id IN (SELECT id FROM cars WHERE user_id = ?1)
			UNION SELECT file_path FROM car_notes WHERE car_id IN (SELECT id FROM cars WHERE user_id = ?1)
			UNION SELECT file_path FROM symptoms WHERE car_id IN (SELECT id FROM cars WHERE user_id = ?1)
			UNION SELECT file_path FROM incident_case_files WHERE car_id IN (SELECT id FROM cars WHERE user_id = ?1)
			UNION SELECT photo_path FROM parking_sessions WHERE car_id IN (SELECT id FROM cars WHERE user_id = ?1)
			UNION SELECT pending_file_path FROM telegram_chat_state
				WHERE chat_id = ?2 OR user_id = ?1 OR active_car_id IN (SELECT id FROM cars WHERE user_id = ?1)
		) AS paths WHERE path IS NOT NULL AND path <> ''
		ON CONFLICT DO NOTHING`, userID, telegramID)
	if err != nil {
		return err
	}
	if userID != 0 {
		if err := enqueueAccountNamespace(ctx, tx, uploads, userID); err != nil {
			return err
		}
	}

	for _, stmt := range []struct {
		query string
		args  []any
	}{
		{"DELETE FROM telegram_chat_state WHERE chat_id = ? OR user_id = ? OR active_car_id IN (SELECT id FROM cars WHERE user_id = ?)", []any{telegramID, userID, userID}},
		{"DELETE FROM telegram_intake_batches WHERE chat_id = ? OR car_id IN (SELECT id FROM cars WHERE user_id = ?)", []any{telegramID, userID}},
		{"DELETE FROM telegram_processed_messages WHERE chat_id = ?", []any{telegramID}},
		{"DELETE FROM pilot_recipients WHERE telegram_id = ?", []any{telegramID}},
		{"DELETE FROM mcp_tokens WHERE legacy_owner_id = ?", []any{telegramID}},
		{"DELETE FROM beta_invites WHERE redeemed_by = ? OR (creator_id = ? AND redeemed_by IS NULL)", []any{userID, userID}},
		{"UPDATE beta_invites SET creator_id = NULL, code = 'deleted:' || id, request_key = 'deleted:' || id WHERE creator_id = ?", []any{userID}},
		{"DELETE FROM garage_member_invites WHERE redeemed_by = ?", []any{userID}},
		{"DELETE FROM users WHERE id = ?", []any{userID}},
	} {
		if _, err := tx.ExecContext(ctx, stmt.query, stmt.args...); err != nil {
			return fmt.Errorf("delete account records: %w", err)
		}
	}
	return nil
}

func enqueueAccountNamespace(ctx context.Context, tx *sql.Tx, uploads string, userID int64) error {
	dir := filepath.Join(uploads, "users", strconv.FormatInt(userID, 10))
	return filepath.WalkDir(dir, func(path string, entry fs.DirEntry, err error) error {
		if path == dir && errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil || entry.IsDir() {
			return err
		}
		rel, err := filepath.Rel(uploads, path)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO account_deletion_files VALUES (?) ON CONFLICT DO NOTHING", filepath.ToSlash(rel))
		return err
	})
}

func purgeAccountSessions(ctx context.Context, tx *sql.Tx, registry *accountdeletion.Registry, users map[int64]bool, preserved map[int64]bool) error {
	rows, err := tx.QueryContext(ctx, "SELECT token, data FROM sessions")
	if err != nil {
		return err
	}
	defer rows.Close()
	var revoked []string
	for rows.Next() {
		var token string
		var data []byte
		if err := rows.Scan(&token, &data); err != nil {
			return err
		}
		_, values, err := (scs.GobCodec{}).Decode(data)
		userID, _ := values["user.id"].(int64)
		telegramID, _ := values["transfer.telegramID"].(int64)
		registered := telegramID > 0 && !registry.Entries[registry.Digest(telegramID)].IsZero()
		if err != nil || users[userID] || registered && !preserved[telegramID] {
			revoked = append(revoked, token)
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, token := range revoked {
		if _, err := tx.ExecContext(ctx, "DELETE FROM sessions WHERE token = ?", token); err != nil {
			return err
		}
	}
	return nil
}

func (s *storeCore) retryAccountFiles(ctx context.Context, files uploads.Store) (removed, pending int, err error) {
	nowUnix := time.Now().Unix()
	if _, err = s.DB.ExecContext(ctx, `DELETE FROM mcp_attachment_uploads WHERE expires_at <= ?`, nowUnix); err != nil {
		return 0, 0, err
	}
	if _, err = s.DB.ExecContext(ctx, `DELETE FROM mcp_attachment_previews WHERE expires_at <= ?`, nowUnix); err != nil {
		return 0, 0, err
	}
	if _, err = s.DB.ExecContext(ctx, `
		DELETE FROM account_deletion_files
		WHERE path IN (
			SELECT uploaded_path FROM mcp_attachment_uploads WHERE uploaded_path IS NOT NULL
			UNION
			SELECT photo_path FROM cars WHERE photo_path IS NOT NULL
			UNION SELECT file_path FROM attachments WHERE file_path IS NOT NULL
			UNION SELECT file_path FROM car_notes WHERE file_path IS NOT NULL
			UNION SELECT file_path FROM symptoms WHERE file_path IS NOT NULL
			UNION SELECT file_path FROM incident_case_files WHERE file_path IS NOT NULL
			UNION SELECT photo_path FROM parking_sessions WHERE photo_path IS NOT NULL
			UNION SELECT pending_file_path FROM telegram_chat_state WHERE pending_file_path IS NOT NULL
		)`); err != nil {
		return 0, 0, err
	}
	paths, err := scanColumn[string](ctx, s.DB, "SELECT path FROM account_deletion_files")
	if err != nil || len(paths) == 0 {
		return 0, 0, err
	}
	for _, path := range paths {
		if err := files.Delete(path); err != nil {
			pending++
			continue
		}
		if _, err := s.DB.ExecContext(ctx, "DELETE FROM account_deletion_files WHERE path = ?", path); err != nil {
			return removed, len(paths) - removed, err
		}
		removed++
	}
	return removed, pending, nil
}

func scanColumn[T any](ctx context.Context, db rowsQuerier, query string) ([]T, error) {
	return queryItems(ctx, db, func(row scanner) (T, error) {
		var value T
		err := row.Scan(&value)
		return value, err
	}, query)
}
