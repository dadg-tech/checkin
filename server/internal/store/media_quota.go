package store

import (
	"context"
)

// MediaUsage is the per-car stored media footprint tracked by the database.
// PhotoPath carries the current cover path so callers with the upload store can
// add its on-disk byte size, which the cars table does not record.
type MediaUsage struct {
	Bytes     int64
	Files     int64
	PhotoPath string
}

// CarMediaUsage sums stored attachment, symptom attachment and incident file
// bytes and counts, plus the car cover photo path when present.
func (s *carCore) CarMediaUsage(ctx context.Context) (MediaUsage, error) {
	var usage MediaUsage
	err := s.DB.QueryRowContext(ctx, `
		SELECT
			COALESCE((SELECT SUM(size_bytes) FROM attachments WHERE car_id = ? AND deleted_at IS NULL), 0) +
			COALESCE((SELECT SUM(size_bytes) FROM symptom_attachments WHERE car_id = ?), 0) +
			COALESCE((SELECT SUM(size_bytes) FROM incident_case_files WHERE car_id = ?), 0),
			(SELECT COUNT(*) FROM attachments WHERE car_id = ? AND deleted_at IS NULL) +
			(SELECT COUNT(*) FROM symptom_attachments WHERE car_id = ?) +
			(SELECT COUNT(*) FROM incident_case_files WHERE car_id = ?) +
			CASE WHEN COALESCE((SELECT photo_path FROM cars WHERE id = ?), '') <> '' THEN 1 ELSE 0 END,
			COALESCE((SELECT photo_path FROM cars WHERE id = ?), '')
	`, s.scope.CarID, s.scope.CarID, s.scope.CarID, s.scope.CarID, s.scope.CarID, s.scope.CarID, s.scope.CarID, s.scope.CarID).
		Scan(&usage.Bytes, &usage.Files, &usage.PhotoPath)
	return usage, err
}
