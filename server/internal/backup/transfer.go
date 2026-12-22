package backup

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"checkin/server/internal/accountdeletion"
	"checkin/server/internal/store"
	"checkin/server/internal/uploads"
)

func registryID(registry *accountdeletion.Registry) string {
	sum := sha256.Sum256(registry.Key)
	return hex.EncodeToString(sum[:])
}

func verifyManifest(dir string, hashes map[string]string, options RestoreOptions) error {
	data, err := os.ReadFile(filepath.Join(dir, manifestFileName))
	// Ordinary recovery also accepts pre-manifest archives.
	if errors.Is(err, os.ErrNotExist) && !options.NewInstance {
		return nil
	}
	if err != nil {
		return err
	}
	var manifest Manifest
	if err = json.Unmarshal(data, &manifest); err != nil {
		return fmt.Errorf("read backup manifest: %w", err)
	}
	if _, err = time.Parse(time.RFC3339Nano, manifest.CreatedAt); err != nil {
		return errors.New("invalid backup creation time")
	}
	names := slices.Sorted(maps.Keys(hashes))
	names = slices.DeleteFunc(names, func(name string) bool { return name == dbFileName })
	if manifest.DBFile != dbFileName || manifest.FileCount != len(names) || !slices.Equal(manifest.Files, names) {
		return errors.New("backup inventory does not match manifest")
	}
	if manifest.Version == 1 && !options.NewInstance {
		return nil
	}
	if manifest.Version != 2 {
		return errors.New("expected a version 2 backup with content hashes; create a new full backup on the upgraded source")
	}
	if !maps.Equal(hashes, manifest.SHA256) {
		return errors.New("backup content does not match manifest hashes")
	}
	registry := options.Registry
	if registry == nil || manifest.RegistryID == "" || manifest.RegistryID != registryID(registry) ||
		!registry.Includes(&accountdeletion.Registry{Key: registry.Key, Entries: manifest.DeletionCutoffs}) {
		return errors.New("provide the source instance's current deletion registry and a full backup taken with that registry")
	}
	return nil
}

func verifyUploadKeys(ctx context.Context, dir string, files []string, ring *uploads.KeyRing) error {
	if err := uploads.CheckEncryptionConfig(dir, ring); err != nil {
		return err
	}
	inner := uploads.NewLocal(dir)
	for _, name := range files {
		if err := ctx.Err(); err != nil {
			return err
		}
		key := strings.TrimPrefix(name, "uploads/")
		if key == uploads.EncryptionMarker {
			continue
		}
		file, err := inner.Open(key)
		if err != nil {
			return err
		}
		_, _, authErr := uploads.EncryptedSize(file, key, ring)
		if err = errors.Join(authErr, file.Close()); err != nil {
			return fmt.Errorf("cannot authenticate restored uploads: %w", err)
		}
	}
	return nil
}

func restoreNewInstance(ctx context.Context, archive io.Reader, target string, options RestoreOptions) (RestoreReport, error) {
	var empty RestoreReport
	if options.Force || options.Registry == nil {
		return empty, errors.New("new instance requires current registry and forbids replacement")
	}
	target = filepath.Clean(target)
	if _, err := os.Lstat(target); err == nil {
		return empty, errors.New("new instance DATA_DIR must not exist")
	} else if !errors.Is(err, os.ErrNotExist) {
		return empty, err
	}
	// Keep every file, including the updated registry, private until the entire
	// restore has succeeded. No existing destination may ever be replaced.
	stage, err := os.MkdirTemp(filepath.Dir(target), ".checkin-transfer-*")
	if err != nil {
		return empty, err
	}
	defer os.RemoveAll(stage)
	if store.IsPostgresDSN(options.DatabaseURL) {
		published := false
		hooks := restorePublishHooks{
			stageParent: filepath.Dir(target),
			publish: func() error {
				if err := publishNewDirectory(stage, target); err != nil {
					return err
				}
				published = true
				return nil
			},
			rollback: func() {
				if published {
					_ = os.RemoveAll(target)
				}
			},
		}
		return restoreInto(ctx, archive, stage, options, hooks)
	}
	report, err := restoreInto(ctx, archive, stage, options, restorePublishHooks{})
	if err != nil {
		return empty, err
	}
	if err = ctx.Err(); err != nil {
		return empty, err
	}
	if err = publishNewDirectory(stage, target); err != nil {
		return empty, fmt.Errorf("publish new data directory: %w", err)
	}
	return report, nil
}
