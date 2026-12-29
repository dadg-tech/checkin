package backup

import (
	"archive/tar"
	"bufio"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"checkin/server/internal/accountdeletion"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"checkin/server/internal/uploads"
)

const (
	manifestFileName  = "manifest.json"
	dbFileName        = "checkin.sqlite"
	maxRestoreTotal   = 512 << 20 // 512 MB
	maxRestorePerFile = 128 << 20 // 128 MB
)

type Manifest struct {
	SHA256          map[string]string    `json:"sha256,omitempty"`
	RegistryID      string               `json:"registryId,omitempty"`
	DeletionCutoffs map[string]time.Time `json:"deletionCutoffs,omitempty"`
	Version         int                  `json:"version"`
	CreatedAt       string               `json:"createdAt"`
	DBFile          string               `json:"dbFile"`
	Files           []string             `json:"files"`
	FileCount       int                  `json:"fileCount"`
}

type RestoreReport struct {
	AccountsRemoved     int
	DBRestored          bool
	FilesRestored       int
	AttachmentsVerified int
}

func writeArchive(ctx context.Context, snapshot referenceStore, snapshotPath, dataDir string, w io.Writer) error {
	uploadsRoot := filepath.Join(dataDir, "uploads")
	uploadFiles, err := collectUploadFiles(uploadsRoot)
	if err != nil {
		return fmt.Errorf("collect upload files: %w", err)
	}

	if _, err := verifyReferences(ctx, snapshot, uploadFiles); err != nil {
		return fmt.Errorf("verify database snapshot: %w", err)
	}

	manifest := Manifest{
		Version:   2,
		CreatedAt: domain.Timestamp(),
		DBFile:    dbFileName,
		Files:     uploadFiles,
		FileCount: len(uploadFiles),
	}
	registry, err := accountdeletion.Load(filepath.Join(dataDir, accountdeletion.RegistryName))
	if err != nil {
		return fmt.Errorf("full backup requires the source instance's current deletion registry: %w", err)
	}
	manifest.RegistryID = registryID(registry)
	manifest.DeletionCutoffs = registry.Entries
	budget := archiveBudget{hashes: make(map[string]string)}
	gz := gzip.NewWriter(w)
	tw := tar.NewWriter(gz)
	if err := writeFileToTar(tw, &budget, dbFileName, snapshotPath); err != nil {
		_ = tw.Close()
		_ = gz.Close()
		return err
	}

	for _, rel := range uploadFiles {
		diskPath := filepath.Join(uploadsRoot, filepath.FromSlash(strings.TrimPrefix(rel, "uploads/")))
		if err := writeFileToTar(tw, &budget, rel, diskPath); err != nil {
			_ = tw.Close()
			_ = gz.Close()
			return err
		}
	}

	// Write the manifest last so the hashes describe exactly the streamed bytes.
	manifest.SHA256 = budget.hashes
	manifestBytes, err := json.Marshal(manifest)
	if err != nil {
		return err
	}
	if err = budget.add(manifestFileName, int64(len(manifestBytes))); err != nil {
		return err
	}
	if err = writeBytesToTar(tw, manifestFileName, manifestBytes); err != nil {
		return err
	}
	if err := tw.Close(); err != nil {
		_ = gz.Close()
		return err
	}
	return gz.Close()
}

type RestoreOptions struct {
	NewInstance           bool
	UploadKeys            *uploads.KeyRing
	Force                 bool
	Registry              *accountdeletion.Registry
	LegacyOwnerTelegramID int64
	DatabaseURL           string
}

// RestoreArchive validates and restores a .tar.gz backup into targetDataDir.
func RestoreArchive(ctx context.Context, archive io.Reader, targetDataDir string, options RestoreOptions) (RestoreReport, error) {
	if options.NewInstance {
		return restoreNewInstance(ctx, archive, targetDataDir, options)
	}
	return restoreInto(ctx, archive, targetDataDir, options, restorePublishHooks{})
}

type restorePublishHooks struct {
	stageParent string
	publish     func() error
	rollback    func()
}

func restoreInto(ctx context.Context, archive io.Reader, targetDataDir string, options RestoreOptions, hooks restorePublishHooks) (RestoreReport, error) {
	var report RestoreReport
	registry := options.Registry
	if registry == nil {
		return report, errors.New("restore requires the current deletion registry")
	}
	registryPath := filepath.Join(targetDataDir, accountdeletion.RegistryName)
	previous, err := accountdeletion.Load(registryPath)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return report, err
	}
	if !registry.Includes(previous) {
		return report, errors.New("restore registry does not include the current registry")
	}

	if err := os.MkdirAll(targetDataDir, 0700); err != nil {
		return report, err
	}

	targetPostgres := store.IsPostgresDSN(options.DatabaseURL)
	targetDB := filepath.Join(targetDataDir, dbFileName)
	if targetPostgres {
		if options.Force {
			if err := verifyCurrentRegistry(ctx, options.DatabaseURL, registry); err != nil {
				return report, err
			}
		}
	} else if _, err := os.Stat(targetDB); err == nil {
		if !options.Force {
			return report, fmt.Errorf("target database %s already exists (use --force to overwrite)", targetDB)
		}
		if err := verifyCurrentRegistry(ctx, targetDB, registry); err != nil {
			return report, err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return report, err
	}

	archiveReader := bufio.NewReader(archive)
	gz, err := gzip.NewReader(archiveReader)
	if err != nil {
		return report, fmt.Errorf("open gzip backup: %w", err)
	}
	defer gz.Close()
	gz.Multistream(false)

	stageParent := targetDataDir
	if hooks.stageParent != "" {
		stageParent = hooks.stageParent
	}
	stageDir, err := os.MkdirTemp(stageParent, ".checkin-restore-*")
	if err != nil {
		return report, err
	}
	defer os.RemoveAll(stageDir)

	tr := tar.NewReader(gz)
	budget := archiveBudget{hashes: make(map[string]string)}
	hasDB := false

	for {
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return report, fmt.Errorf("read backup archive: %w", err)
		}
		if hdr.Typeflag == tar.TypeDir {
			continue
		}
		if hdr.Typeflag != tar.TypeReg {
			return report, fmt.Errorf("unsupported tar entry type %d for %q", hdr.Typeflag, hdr.Name)
		}

		cleanName, ok := validateTarEntryName(hdr.Name)
		if !ok {
			return report, fmt.Errorf("unsafe archive entry path %q", hdr.Name)
		}
		if err := budget.add(cleanName, hdr.Size); err != nil {
			return report, err
		}

		destPath := filepath.Join(stageDir, filepath.FromSlash(cleanName))
		if err := os.MkdirAll(filepath.Dir(destPath), 0700); err != nil {
			return report, err
		}
		out, err := os.OpenFile(destPath, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0600)
		if err != nil {
			return report, err
		}
		hash := sha256.New()
		_, copyErr := io.Copy(io.MultiWriter(out, hash), tr)
		if cleanName != manifestFileName {
			budget.hashes[cleanName] = hex.EncodeToString(hash.Sum(nil))
		}
		closeErr := out.Close()
		if err := errors.Join(copyErr, closeErr); err != nil {
			return report, err
		}

		if cleanName == dbFileName {
			hasDB = true
		}
	}

	// Check the gzip footer and the final age chunk before publishing any data.
	var extra [1]byte
	if _, err := io.ReadFull(gz, extra[:]); err != io.EOF {
		return report, fmt.Errorf("unexpected data or invalid gzip footer (%v)", err)
	}
	if _, err := archiveReader.ReadByte(); err != io.EOF {
		return report, fmt.Errorf("unexpected data or invalid backup trailer (%v)", err)
	}

	if !hasDB {
		return report, errors.New("backup archive is missing checkin.sqlite")
	}

	if err := verifyManifest(stageDir, budget.hashes, options); err != nil {
		return report, err
	}
	// Verify restored database integrity and that every referenced attachment/photo file exists in staged uploads.
	stagedDBPath := filepath.Join(stageDir, dbFileName)
	stagedStore, err := store.Open(ctx, stagedDBPath)
	if err != nil {
		return report, fmt.Errorf("open restored database: %w", err)
	}
	var integrity string
	if err := stagedStore.Database().QueryRowContext(ctx, "PRAGMA integrity_check").Scan(&integrity); err != nil {
		stagedStore.Database().Close()
		return report, fmt.Errorf("verify restored database: %w", err)
	}
	if integrity != "ok" {
		stagedStore.Database().Close()
		return report, fmt.Errorf("restored database integrity check failed: %s", integrity)
	}

	if options.NewInstance {
		if err := stagedStore.RequireSupportedBackupSchema(ctx); err != nil {
			stagedStore.Database().Close()
			return report, err
		}
	}
	if err := discardCredentials(ctx, stagedStore); err != nil {
		stagedStore.Database().Close()
		return report, fmt.Errorf("discard restored sessions and tokens: %w", err)
	}
	defer stagedStore.Database().Close()
	appliedTable, err := tableExists(ctx, stagedStore, "account_deletion_applied")
	if err != nil {
		return report, err
	}
	stagedUploads := filepath.Join(stageDir, "uploads")
	if options.NewInstance || appliedTable || len(registry.Entries) != 0 {
		if err := stagedStore.Migrate(ctx); err != nil {
			return report, fmt.Errorf("migrate database for deletion replay: %w", err)
		}
		if options.LegacyOwnerTelegramID > 0 {
			if err := stagedStore.ClaimBootstrapOwner(ctx, options.LegacyOwnerTelegramID); err != nil {
				return report, fmt.Errorf("claim legacy garage in restore: %w", err)
			}
		}
		result, err := stagedStore.ApplyAccountDeletions(ctx, registry, stagedUploads)
		if err != nil {
			return report, fmt.Errorf("apply deletion registry to restore: %w", err)
		}
		if result.FilesPending > 0 {
			return report, errors.New("file deletion incomplete in restored archive")
		}
		report.AccountsRemoved = result.AccountsRemoved
	}
	uploadFiles, err := collectUploadFiles(stagedUploads)
	if err != nil {
		return report, err
	}
	if options.NewInstance {
		if err := verifyUploadKeys(ctx, stagedUploads, uploadFiles, options.UploadKeys); err != nil {
			return report, err
		}
	}
	attachmentsVerified, err := verifyReferences(ctx, stagedStore, uploadFiles)
	if err != nil {
		return report, fmt.Errorf("verify restored database: %w", err)
	}
	if targetPostgres {
		pgStore, err := store.Open(ctx, options.DatabaseURL)
		if err != nil {
			return report, fmt.Errorf("open target postgres database: %w", err)
		}
		defer pgStore.Close()
		if err := pgStore.Database().PingContext(ctx); err != nil {
			return report, fmt.Errorf("connect target postgres database: %w", err)
		}

		// Stage filesystem changes with full rollback BEFORE committing into
		// PostgreSQL so a failed file/directory cutover never leaves PostgreSQL
		// populated without its files, and a failed PostgreSQL transfer restores
		// the previous uploads and deletion registry.
		var (
			hadPrevRegistry   bool
			prevRegistryBytes []byte
			movedPrevUploads  bool
			installedUploads  bool
		)
		targetUploads := filepath.Join(targetDataDir, "uploads")
		prevUploads := filepath.Join(stageDir, "previous-uploads")
		if hooks.rollback == nil {
			if raw, readErr := os.ReadFile(registryPath); readErr == nil {
				hadPrevRegistry = true
				prevRegistryBytes = raw
			} else if !errors.Is(readErr, os.ErrNotExist) {
				return report, fmt.Errorf("read existing deletion registry: %w", readErr)
			}
		}
		rollbackFiles := func() {
			if hooks.rollback != nil {
				hooks.rollback()
				return
			}
			if installedUploads {
				_ = os.RemoveAll(targetUploads)
			}
			if movedPrevUploads {
				_ = os.Rename(prevUploads, targetUploads)
			}
			if hadPrevRegistry {
				_ = os.WriteFile(registryPath, prevRegistryBytes, 0600)
			} else {
				_ = os.Remove(registryPath)
			}
		}

		if err := registry.Save(registryPath); err != nil {
			return report, fmt.Errorf("install deletion registry: %w", err)
		}
		if options.Force && hooks.rollback == nil {
			if _, statErr := os.Lstat(targetUploads); statErr == nil {
				if err := os.Rename(targetUploads, prevUploads); err != nil {
					rollbackFiles()
					return report, fmt.Errorf("preserve previous uploads: %w", err)
				}
				movedPrevUploads = true
			} else if !errors.Is(statErr, os.ErrNotExist) {
				rollbackFiles()
				return report, fmt.Errorf("inspect existing uploads: %w", statErr)
			}
		}
		if len(uploadFiles) > 0 {
			if err := os.Rename(stagedUploads, targetUploads); err != nil {
				rollbackFiles()
				return report, fmt.Errorf("install restored uploads: %w", err)
			}
			installedUploads = true
		}
		if hooks.publish != nil {
			if err := ctx.Err(); err != nil {
				rollbackFiles()
				return report, err
			}
			if err := hooks.publish(); err != nil {
				rollbackFiles()
				return report, fmt.Errorf("publish new data directory: %w", err)
			}
		}
		if _, err := store.TransferDatabase(ctx, stagedStore, pgStore, store.TransferOptions{
			TruncateDestination: options.Force,
		}); err != nil {
			rollbackFiles()
			return report, fmt.Errorf("load restored data into postgres: %w", err)
		}
		if err := stagedStore.Close(); err != nil {
			return report, err
		}
		report.DBRestored = true
		report.FilesRestored = len(uploadFiles)
		report.AttachmentsVerified = attachmentsVerified
		return report, nil
	}

	compactPath := filepath.Join(stageDir, "restored.sqlite")
	compactErr := stagedStore.Backup(ctx, compactPath)
	if err := errors.Join(compactErr, stagedStore.Database().Close()); err != nil {
		return report, err
	}

	if err := registry.Save(registryPath); err != nil {
		return report, fmt.Errorf("install deletion registry: %w", err)
	}
	// Remove any WAL/SHM sidecar files before replacing the target DB.
	_ = os.Remove(stagedDBPath + "-wal")
	_ = os.Remove(stagedDBPath + "-shm")
	if options.Force {
		_ = os.Remove(targetDB + "-wal")
		_ = os.Remove(targetDB + "-shm")
		_ = os.RemoveAll(filepath.Join(targetDataDir, "uploads"))
	}

	if err := os.Rename(compactPath, targetDB); err != nil {
		return report, err
	}
	if len(uploadFiles) > 0 {
		targetUploads := filepath.Join(targetDataDir, "uploads")
		if err := os.Rename(stagedUploads, targetUploads); err != nil {
			return report, err
		}
	}

	report.DBRestored = true
	report.FilesRestored = len(uploadFiles)
	report.AttachmentsVerified = attachmentsVerified
	return report, nil
}

func verifyCurrentRegistry(ctx context.Context, path string, registry *accountdeletion.Registry) error {
	db, err := store.OpenBackupSource(ctx, path)
	if err != nil {
		return err
	}
	defer db.Database().Close()
	exists, err := tableExists(ctx, db, "account_deletion_applied")
	if err != nil || !exists {
		return err
	}
	return db.RequireDeletionRegistry(ctx, registry)
}

func verifyReferences(ctx context.Context, db referenceStore, uploadFiles []string) (int, error) {
	if err := db.CheckForeignKeys(ctx); err != nil {
		return 0, err
	}

	photos, err := db.AllCarPhotoPaths(ctx)
	if err != nil {
		return 0, err
	}
	attachments, err := db.AllAttachmentFilePaths(ctx)
	if err != nil {
		return 0, err
	}
	noteFiles, err := optionalFilePaths(ctx, db, "car_notes", "SELECT file_path FROM car_notes WHERE file_path IS NOT NULL")
	if err != nil {
		return 0, err
	}
	pendingPhotos, err := optionalFilePaths(ctx, db, "telegram_chat_state", "SELECT pending_file_path FROM telegram_chat_state WHERE pending_file_path IS NOT NULL")
	if err != nil {
		return 0, err
	}
	recordings, err := optionalFilePaths(ctx, db, "symptoms", "SELECT file_path FROM symptoms WHERE file_path IS NOT NULL")
	if err != nil {
		return 0, err
	}
	symptomAttachments, err := optionalFilePaths(ctx, db, "symptom_attachments", "SELECT file_path FROM symptom_attachments WHERE file_path IS NOT NULL")
	if err != nil {
		return 0, err
	}
	parkingPhotos, err := optionalFilePaths(ctx, db, "parking_sessions", "SELECT photo_path FROM parking_sessions WHERE photo_path <> ''")
	if err != nil {
		return 0, err
	}
	incidentFiles, err := optionalFilePaths(ctx, db, "incident_case_files", "SELECT file_path FROM incident_case_files WHERE file_path IS NOT NULL")
	if err != nil {
		return 0, err
	}
	files := make(map[string]struct{}, len(uploadFiles))
	for _, name := range uploadFiles {
		files[name] = struct{}{}
	}
	for _, group := range []struct {
		kind  string
		paths []string
	}{
		{"car photo", photos},
		{"attachment", attachments},
		{"car note file", noteFiles},
		{"pending Telegram photo", pendingPhotos},
		{"symptom recording", recordings},
		{"symptom attachment", symptomAttachments},
		{"parking photo", parkingPhotos},
		{"incident file", incidentFiles},
	} {
		for _, rel := range group.paths {
			if !fs.ValidPath(rel) || rel == "." || strings.Contains(rel, "\\") {
				return 0, fmt.Errorf("invalid %s path %q", group.kind, rel)
			}
			if _, ok := files["uploads/"+rel]; !ok {
				return 0, fmt.Errorf("%s %q missing from backup", group.kind, rel)
			}
		}
	}
	return len(attachments) + len(symptomAttachments), nil
}

func tableExists(ctx context.Context, db databaseTableStore, name string) (bool, error) {
	return db.TableExists(ctx, name)
}

func optionalFilePaths(ctx context.Context, db databaseTableStore, table, query string) ([]string, error) {
	exists, err := tableExists(ctx, db, table)
	if err != nil || !exists {
		return nil, err
	}
	rows, err := db.Database().QueryContext(ctx, query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var paths []string
	for rows.Next() {
		var rel string
		if err := rows.Scan(&rel); err != nil {
			return nil, err
		}
		paths = append(paths, rel)
	}
	return paths, rows.Err()
}

func collectUploadFiles(uploadsRoot string) ([]string, error) {
	info, err := os.Stat(uploadsRoot)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, nil
	}

	var files []string
	err = filepath.WalkDir(uploadsRoot, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.IsDir() {
			if strings.HasPrefix(d.Name(), ".") && p != uploadsRoot {
				return filepath.SkipDir
			}
			return nil
		}
		// Skip temporary staging files and symlinks.
		if !d.Type().IsRegular() || (strings.HasPrefix(d.Name(), ".") && p != filepath.Join(uploadsRoot, uploads.EncryptionMarker)) {
			return nil
		}
		rel, err := filepath.Rel(uploadsRoot, p)
		if err != nil {
			return err
		}
		name := "uploads/" + filepath.ToSlash(rel)
		if _, ok := validateTarEntryName(name); !ok {
			return fmt.Errorf("invalid upload path %q", name)
		}
		files = append(files, name)
		return nil
	})
	if err != nil {
		return nil, err
	}
	sort.Strings(files)
	return files, nil
}

func writeBytesToTar(tw *tar.Writer, name string, data []byte) error {
	hdr := &tar.Header{
		Name: name,
		Mode: 0600,
		Size: int64(len(data)),
	}
	if err := tw.WriteHeader(hdr); err != nil {
		return err
	}
	_, err := tw.Write(data)
	return err
}

func writeFileToTar(tw *tar.Writer, budget *archiveBudget, tarName, diskPath string) error {
	f, err := os.Open(diskPath)
	if err != nil {
		return err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("backup entry %q is not a regular file", tarName)
	}
	if err := budget.add(tarName, info.Size()); err != nil {
		return err
	}
	hdr := &tar.Header{
		Name:    tarName,
		Mode:    0600,
		Size:    info.Size(),
		ModTime: info.ModTime(),
	}
	if err := tw.WriteHeader(hdr); err != nil {
		return err
	}
	hash := sha256.New()
	_, err = io.Copy(io.MultiWriter(tw, hash), f)
	budget.hashes[tarName] = hex.EncodeToString(hash.Sum(nil))
	return err
}

type archiveBudget struct {
	hashes map[string]string
	total  int64
}

func (b *archiveBudget) add(name string, size int64) error {
	if name == manifestFileName && size > 16<<20 || name != manifestFileName && len(b.hashes) >= 100_000 {
		return errors.New("backup inventory exceeds limits")
	}
	if size < 0 || size > maxRestorePerFile {
		return fmt.Errorf("archive entry %q exceeds the %d byte limit", name, maxRestorePerFile)
	}
	b.total += size
	if b.total > maxRestoreTotal {
		return fmt.Errorf("archive exceeds the %d byte limit", maxRestoreTotal)
	}
	return nil
}

func validateTarEntryName(name string) (string, bool) {
	if name == "" || strings.Contains(name, "\\") {
		return "", false
	}
	clean := path.Clean(name)
	if clean != name || strings.HasPrefix(clean, "/") || clean == "." || clean == ".." || strings.HasPrefix(clean, "../") {
		return "", false
	}
	if clean == manifestFileName || clean == dbFileName {
		return clean, true
	}
	if strings.HasPrefix(clean, "uploads/") && clean != "uploads/" {
		return clean, true
	}
	return "", false
}
