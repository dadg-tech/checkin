package httpapi

import (
	"context"
	"io"
	"log/slog"
	"os"
	"path"
	"strings"
	"sync"

	"checkin/server/internal/domain"
	"checkin/server/internal/uploads"
)

// carPhotoRepo is the narrow persistence port needed to read a car's cover
// photo. Car repositories satisfy it; handlers pass the garage port.
type carPhotoRepo interface {
	Photo(ctx context.Context) (path, contentType *string, err error)
}

// media owns uploaded files, the per-car photo preview cache and the lock that
// keeps photo reads consistent with replacement and deletion. Handlers keep
// HTTP translation; file lifecycle and per-car path validation live here.
type media struct {
	files    uploads.Store
	photoMu  sync.RWMutex
	previews photoPreviews
}

func newMedia(files uploads.Store) *media {
	return &media{files: files}
}

func (m *media) put(name string, src io.Reader, limit int64) (int64, error) {
	return m.files.Put(name, src, limit)
}

// Open reads a stored upload. It is exported so packages that render media
// reports can depend on the narrow Open port instead of the whole upload store.
func (m *media) Open(storedPath string) (uploads.File, error) {
	return m.files.Open(storedPath)
}

// openCarPhoto only serves files inside the car's upload directory or legacy
// root-level car photos.
func (m *media) openCarPhoto(scope domain.CarScope, storedPath string) (uploads.File, error) {
	dir, name := path.Split(storedPath)
	switch {
	case dir == carUploadPath(scope, "")+"/":
		return m.files.Open(storedPath)
	case dir == "" && (strings.HasPrefix(name, "car-") || name == "car.jpg"):
		return m.files.Open(storedPath)
	default:
		return nil, os.ErrNotExist
	}
}

func (m *media) openAttachment(scope domain.CarScope, storedPath string) (uploads.File, error) {
	dir, _ := path.Split(storedPath)
	// Single-garage uploads predate the per-car directories.
	if dir != carUploadPath(scope, "attachments")+"/" && dir != "attachments/" {
		return nil, os.ErrNotExist
	}
	return m.files.Open(storedPath)
}

// carPhotoSnapshot is a consistent view of the current cover file.
type carPhotoSnapshot struct {
	StoredPath  *string
	ContentType *string
	File        uploads.File
	Preview     *photoPreview
}

// readCarPhoto resolves the current photo and opens it under the photo lock.
// When reservePreview is set, the returned preview slot is bound to the
// immutable stored path. Callers must close File.
func (m *media) readCarPhoto(ctx context.Context, scope domain.CarScope, repo carPhotoRepo, reservePreview bool) (carPhotoSnapshot, error) {
	m.photoMu.RLock()
	defer m.photoMu.RUnlock()
	storedPath, contentType, err := repo.Photo(ctx)
	snap := carPhotoSnapshot{StoredPath: storedPath, ContentType: contentType}
	if err != nil || storedPath == nil {
		return snap, err
	}
	file, err := m.openCarPhoto(scope, *storedPath)
	if err != nil {
		return snap, err
	}
	snap.File = file
	if reservePreview {
		snap.Preview = m.previews.reserve(*storedPath)
	}
	return snap, nil
}

// applyPhoto runs commit while holding the photo lock, then removes the staged
// or replaced file and caches the new preview. Removing files inside the lock
// prevents a concurrent reader from caching a preview for a deleted path.
// stagedPath is the newly written file (nil for deletion); published reports
// whether the store now references it.
func (m *media) applyPhoto(scope domain.CarScope, stagedPath *string, preview *imagePreview, commit func() (previous *string, published bool, err error)) error {
	m.photoMu.Lock()
	defer m.photoMu.Unlock()
	previous, published, err := commit()
	if err != nil || !published {
		m.removePhoto(scope, stagedPath)
		return err
	}
	m.removePhoto(scope, previous)
	if stagedPath != nil && preview != nil && len(preview.data) <= maxCachedPreviewBytes {
		m.previews.reserve(*stagedPath).image = *preview
	}
	return nil
}

// applyCarDeletion runs the store deletion under the photo lock and then
// evicts previews and files returned for the removed car.
func (m *media) applyCarDeletion(scope domain.CarScope, remove func() ([]string, error)) error {
	m.photoMu.Lock()
	defer m.photoMu.Unlock()
	paths, err := remove()
	if err != nil {
		return err
	}
	for _, storedPath := range paths {
		m.removePhoto(scope, &storedPath)
	}
	return nil
}

func (m *media) removePhoto(scope domain.CarScope, name *string) {
	if name == nil {
		return
	}
	m.previews.forget(*name)
	m.removeFiles(scope, []string{*name})
}

// removeFiles deletes per-car uploads, skipping empty and legacy paths that
// do not belong to the scope.
func (m *media) removeFiles(scope domain.CarScope, paths []string) {
	for _, p := range paths {
		// Older uploads have no per-car prefix.
		if p == "" || (strings.HasPrefix(p, "users/") && !strings.HasPrefix(p, carUploadPath(scope, "")+"/")) {
			continue
		}
		if err := m.files.Delete(p); err != nil {
			slog.Error("remove upload file", "error", err)
		}
	}
}
