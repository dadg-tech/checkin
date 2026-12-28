// Package attachmentmigration copies only database-referenced uploads.
package attachmentmigration

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"fmt"
	"io"
	"io/fs"
	"path"
	"strings"

	"checkin/server/internal/domain"
	"checkin/server/internal/uploads"
)

// One statement gives all references the same SQLite snapshot. Keep soft-deleted
// attachments (still restorable), but never sweep unreferenced disk contents.
const references = `
WITH refs(kind, car, key, size, owner) AS (
 SELECT 'cover', id, photo_path, NULL, user_id FROM cars WHERE photo_path <> ''
 UNION ALL SELECT 'attachment', car_id, file_path, size_bytes, NULL FROM attachments
 UNION ALL SELECT 'symptom', car_id, file_path, NULL, NULL FROM symptoms
 UNION ALL SELECT 'symptom_attachment', car_id, file_path, size_bytes, NULL FROM symptom_attachments
 UNION ALL SELECT 'telegram', active_car_id, pending_file_path, pending_size_bytes, COALESCE(user_id, 0) FROM telegram_chat_state
 UNION ALL SELECT 'mcp', car_id, uploaded_path, uploaded_size_bytes, NULL FROM mcp_attachment_uploads
 UNION ALL SELECT 'incident', car_id, file_path, size_bytes, NULL FROM incident_case_files
)
SELECT kind, car, key, size, cars.user_id,
 EXISTS(SELECT 1 FROM account_deletion_files WHERE path = refs.key)
FROM refs LEFT JOIN cars ON cars.id = refs.car AND (refs.owner IS NULL OR cars.user_id = refs.owner)
WHERE key IS NOT NULL ORDER BY key, kind, car`

type entry struct {
	Key              string
	Owner, Car, Size int64
	SHA256           string
	Sources          []string
}

func validKey(kind string, e entry) bool {
	if !fs.ValidPath(e.Key) || strings.ContainsAny(e.Key, "\\\x00\r\n") || e.Owner <= 0 || e.Car <= 0 {
		return false
	}
	dir, name := path.Split(e.Key)
	if strings.HasPrefix(name, ".") {
		return false
	}
	base := fmt.Sprintf("users/%d/cars/%d/", e.Owner, e.Car)
	switch kind {
	case "cover":
		return (dir == base || dir == "") && (name == "car.jpg" || strings.HasPrefix(name, "car-"))
	case "symptom", "symptom_attachment":
		return dir == base+"symptoms/"
	case "mcp":
		return dir == base+"attachments/"
	case "attachment", "telegram", "incident":
		return dir == base+"attachments/" || dir == "attachments/" || dir == ""
	}
	return false
}

func read(files uploads.Store, key string) ([]byte, error) {
	f, err := files.Open(key)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, int64(domain.MaxAttachmentBytes+uploads.MaxEnvelopeOverhead+1)))
	if err != nil {
		return nil, err
	}
	if len(b) == 0 || len(b) > domain.MaxAttachmentBytes+uploads.MaxEnvelopeOverhead {
		return nil, fmt.Errorf("invalid size %d", len(b))
	}
	return b, nil
}

func digest(b []byte) string { return fmt.Sprintf("%x", sha256.Sum256(b)) }

func inventory(ctx context.Context, db *sql.DB, files, logical uploads.Store, prefix string) ([]entry, error) {
	rows, err := db.QueryContext(ctx, references)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var entries []entry
	var logicalSize int64
	for rows.Next() {
		var e entry
		var kind string
		var size sql.NullInt64
		var deleting bool
		if err := rows.Scan(&kind, &e.Car, &e.Key, &size, &e.Owner, &deleting); err != nil {
			return nil, err
		}
		if deleting || !validKey(kind, e) || len(prefix)+1+len(e.Key) > 1024 {
			return nil, fmt.Errorf("unsafe or pending deletion: %q", e.Key)
		}
		if len(entries) == 0 || entries[len(entries)-1].Key != e.Key {
			data, err := read(files, e.Key)
			if err != nil {
				return nil, fmt.Errorf("source %q: %w", e.Key, err)
			}
			encrypted, _, err := uploads.Inspect(files, e.Key)
			if err != nil {
				return nil, fmt.Errorf("inspect source %q: %w", e.Key, err)
			}
			logicalSize = int64(len(data))
			if encrypted {
				file, err := logical.Open(e.Key)
				if err != nil {
					return nil, fmt.Errorf("decrypt source %q: %w", e.Key, err)
				}
				logicalSize, err = file.Seek(0, io.SeekEnd)
				file.Close()
				if err != nil {
					return nil, err
				}
				if logicalSize >= int64(len(data)) {
					return nil, fmt.Errorf("upload encryption keys required for %q", e.Key)
				}
			}
			if logicalSize <= 0 || logicalSize > domain.MaxAttachmentBytes {
				return nil, fmt.Errorf("invalid upload size: %q", e.Key)
			}
			e.Size = int64(len(data))
			e.SHA256 = digest(data)
			entries = append(entries, e)
		}
		current := &entries[len(entries)-1]
		if current.Car != e.Car || current.Owner != e.Owner || (size.Valid && size.Int64 != logicalSize) {
			return nil, fmt.Errorf("inconsistent owner or size: %q", e.Key)
		}
		current.Sources = append(current.Sources, kind)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(entries) == 0 {
		return nil, fmt.Errorf("no referenced uploads")
	}
	return entries, nil
}
