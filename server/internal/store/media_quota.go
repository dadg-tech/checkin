package store

import (
	"context"
	"database/sql"
	"errors"
	"io"
	"io/fs"

	"checkin/server/internal/uploads"
)

var ErrMediaQuotaExceeded = errors.New("car media quota exceeded")

// MediaQuota limits uploads per car. A zero limit is unlimited.
type MediaQuota struct {
	MaxBytes int64
	MaxFiles int64
}

type MediaUsage struct {
	Bytes int64
	Files int64
}

// SetMediaFiles supplies the upload store for media predating the size columns.
// Set it at startup, before serving requests or starting workers.
func (s *GarageRepo) SetMediaFiles(files uploads.Store) { s.mediaFiles = files }

// SetMediaQuota configures upload limits at startup, before requests or workers.
func (s *GarageRepo) SetMediaQuota(q MediaQuota) { s.mediaQuota = q }

func (s *AttachmentRepo) CarMediaUsage(ctx context.Context) (MediaUsage, error) {
	return s.carMediaUsage(ctx, s.DB, false, true)
}

const mediaUsageRows = `
	SELECT size_bytes, NULL AS legacy_path FROM attachments WHERE car_id = ?1 AND deleted_at IS NULL
	UNION ALL SELECT size_bytes, NULL FROM symptom_attachments WHERE car_id = ?1
	UNION ALL SELECT size_bytes, NULL FROM incident_case_files WHERE car_id = ?1
	UNION ALL SELECT file_size_bytes, file_path FROM symptoms WHERE car_id = ?1 AND COALESCE(file_path, '') <> ''
	UNION ALL SELECT photo_size_bytes, photo_path FROM cars WHERE id = ?1 AND NOT ?2 AND COALESCE(photo_path, '') <> ''`

func (s *carCore) carMediaUsage(ctx context.Context, db carQuerier, replacingCover, includeBytes bool) (MediaUsage, error) {
	var usage MediaUsage
	var legacy int64
	err := db.QueryRowContext(ctx, `
		WITH media AS (`+mediaUsageRows+`)
		SELECT COALESCE(SUM(size_bytes), 0), COUNT(*), COUNT(*) - COUNT(size_bytes) FROM media
	`, s.scope.CarID, replacingCover).Scan(&usage.Bytes, &usage.Files, &legacy)
	if err != nil || legacy == 0 || !includeBytes || s.account.mediaFiles == nil {
		return usage, err
	}
	paths, err := queryItems(ctx, db, func(row scanner) (string, error) {
		var path string
		err := row.Scan(&path)
		return path, err
	}, `WITH media AS (`+mediaUsageRows+`) SELECT legacy_path FROM media WHERE size_bytes IS NULL`, s.scope.CarID, replacingCover)
	if err != nil {
		return usage, err
	}
	for _, path := range paths {
		file, err := s.account.mediaFiles.Open(path)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return usage, err
		}
		size, err := file.Seek(0, io.SeekEnd)
		file.Close()
		if err != nil {
			return usage, err
		}
		usage.Bytes += size
	}
	return usage, nil
}

// Call under the car write lock, once replay checks have run.
func (s *carCore) checkMediaQuota(ctx context.Context, tx *sql.Tx, bytes, files int64, replacingCover bool) error {
	maxBytes, maxFiles := s.account.mediaQuota.MaxBytes, s.account.mediaQuota.MaxFiles
	if maxBytes == 0 && maxFiles == 0 {
		return nil
	}
	usage, err := s.carMediaUsage(ctx, tx, replacingCover, maxBytes > 0)
	if err != nil {
		return err
	}
	if (maxBytes > 0 && bytes > maxBytes-usage.Bytes) || (maxFiles > 0 && files > maxFiles-usage.Files) {
		return ErrMediaQuotaExceeded
	}
	return nil
}
