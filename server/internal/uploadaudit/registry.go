package uploadaudit

import (
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"strings"

	"checkin/server/internal/accountdeletion"
	_ "modernc.org/sqlite"
)

// Never filter archived cars, soft-deleted records or expired tickets.
const uploadReferences = `
 SELECT 'car',id,photo_path,NULL FROM cars WHERE photo_path <> ''
 UNION ALL SELECT 'attachment',car_id,file_path,size_bytes FROM attachments
 UNION ALL SELECT 'symptom',car_id,file_path,NULL FROM symptoms WHERE file_path IS NOT NULL
 UNION ALL SELECT 'telegram',active_car_id,pending_file_path,pending_size_bytes FROM telegram_chat_state WHERE pending_file_path IS NOT NULL
 UNION ALL SELECT 'mcp',car_id,uploaded_path,uploaded_size_bytes FROM mcp_attachment_uploads WHERE uploaded_path IS NOT NULL
 UNION ALL SELECT 'previous',car_id,previous_path,NULL FROM mcp_cover_uploads WHERE previous_path IS NOT NULL
 UNION ALL SELECT 'deletion',NULL,path,NULL FROM account_deletion_files`

type reference struct {
	kind string
	size sql.NullInt64
}

type catalog struct {
	cars map[string]bool
	refs map[string][]reference
}

func readCatalog(tx *sql.Tx) (catalog, error) {
	c := catalog{map[string]bool{}, map[string][]reference{}}
	var complete bool
	var version int
	// Version 6 was never shipped; squashed baseline starts directly at version 110.
	// Raise the upper bound (110) only after auditing new migrations for upload references.
	if err := tx.QueryRow(`SELECT COALESCE(max(version_id), 0),
 min(is_applied)=1 AND (
     (min(version_id)=110 AND max(version_id)=110 AND count(DISTINCT version_id)=1)
  OR (min(version_id)=1 AND max(version_id) BETWEEN 91 AND 110 AND sum(version_id=6)=0 AND count(DISTINCT version_id)=max(version_id)-1)
 )
 FROM goose_db_version WHERE version_id<>0`).Scan(&version, &complete); err != nil {
		return c, err
	}
	if !complete {
		return c, errors.New("unsupported migration set, review upload registry")
	}
	var ok string
	if err := tx.QueryRow("PRAGMA quick_check").Scan(&ok); err != nil {
		return c, err
	}
	if ok != "ok" {
		return c, errors.New("SQLite quick_check failed")
	}
	if err := tx.QueryRow("SELECT NOT EXISTS(SELECT 1 FROM pragma_foreign_key_check)").Scan(&complete); err != nil {
		return c, err
	}
	if !complete {
		return c, errors.New("broken foreign keys")
	}
	rows, err := tx.Query("SELECT id,user_id FROM cars")
	if err != nil {
		return c, err
	}
	defer rows.Close()
	owners := map[int64]int64{}
	for rows.Next() {
		var car, owner int64
		if err := rows.Scan(&car, &owner); err != nil {
			return c, err
		}
		owners[car] = owner
		c.cars[fmt.Sprintf("users/%d/cars/%d", owner, car)] = true
	}
	if err := rows.Err(); err != nil {
		return c, err
	}
	query := uploadReferences
	if version >= 102 {
		query += " UNION ALL SELECT 'parking',car_id,photo_path,photo_size FROM parking_sessions WHERE photo_path <> ''"
	}
	rows, err = tx.Query(query + " ORDER BY 3,1")
	if err != nil {
		return c, err
	}
	defer rows.Close()
	for rows.Next() {
		var r reference
		var key string
		var car sql.NullInt64
		if err := rows.Scan(&r.kind, &car, &key, &r.size); err != nil {
			return c, err
		}
		if !fs.ValidPath(key) || key == "." || strings.ContainsAny(key, "\\\x00\r\n") {
			return c, errors.New("invalid upload reference")
		}
		if r.kind != "deletion" && strings.HasPrefix(key, "users/") && (!car.Valid || owners[car.Int64] <= 0 || !strings.HasPrefix(key, fmt.Sprintf("users/%d/cars/%d/", owners[car.Int64], car.Int64))) {
			return c, fmt.Errorf("car mismatch for %q", key)
		}
		c.refs[key] = append(c.refs[key], r)
	}
	return c, rows.Err()
}

func checkDeletions(tx *sql.Tx, path string) error {
	registry, err := accountdeletion.Load(path)
	if err != nil {
		return err
	}
	rows, err := tx.Query("SELECT digest FROM account_deletion_applied")
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var digest string
		if err := rows.Scan(&digest); err != nil {
			return err
		}
		if registry.Entries[digest].IsZero() {
			return errors.New("incomplete deletion registry")
		}
		delete(registry.Entries, digest)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	var pending bool
	if err := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM account_deletion_files)").Scan(&pending); err != nil {
		return err
	}
	if pending || len(registry.Entries) > 0 {
		return errors.New("pending account deletion")
	}
	return nil
}
