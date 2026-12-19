package attachmentmigration

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"checkin/server/internal/store"
	"checkin/server/internal/uploads"
)

type Options struct {
	DB, Uploads, Mode, Approve string
	Target                     Target
	KeyRing                    *uploads.KeyRing
}

type manifest struct {
	Target  Target
	Entries []entry
}

func Run(ctx context.Context, opts Options, out io.Writer) (err error) {
	if opts.Mode != "plan" && opts.Mode != "apply" && opts.Mode != "verify" {
		return errors.New("expected plan, apply or verify")
	}
	if opts.DB == "" || opts.Uploads == "" {
		return errors.New("explicit -db and -uploads required")
	}
	t := opts.Target
	if err := t.validate(); err != nil {
		return err
	}
	dir, err := filepath.Abs(opts.Uploads)
	if err != nil {
		return err
	}
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() {
		return errors.New("expected uploads directory, not a symlink")
	}
	db, err := store.OpenBackupSource(ctx, opts.DB)
	if err != nil {
		return err
	}
	defer db.Close()
	files := uploads.NewLocal(dir)
	logical := uploads.WrapEncrypted(files, opts.KeyRing)
	entries, err := inventory(ctx, db.DB, files, logical, t.Prefix)
	if err != nil {
		return err
	}
	plan := manifest{t, entries}
	encoded, err := json.Marshal(plan)
	if err != nil {
		return err
	}
	id := digest(encoded)
	var total int64
	for _, e := range entries {
		total += e.Size
	}
	if opts.Mode == "plan" {
		return json.NewEncoder(out).Encode(struct {
			Plan   manifest
			Count  int
			Bytes  int64
			SHA256 string
		}{plan, len(entries), total, id})
	}
	if id != opts.Approve {
		return errors.New("missing or stale -approve digest, review a fresh plan")
	}
	objects, err := t.list(ctx)
	if err != nil {
		return err
	}
	tmp, err := os.MkdirTemp("", "checkin-migration-*")
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, os.RemoveAll(tmp)) }()
	file := filepath.Join(tmp, "payload")
	// Check existing content before publishing anything. A failed LIST or GET
	// must never be interpreted as permission to overwrite.
	var missing []entry
	var problems, verified, copied int
	for _, e := range entries {
		size, ok := objects[e.Key]
		if !ok {
			missing = append(missing, e)
			if opts.Mode == "verify" {
				fmt.Fprintf(out, "missing %q\n", e.Key)
				problems++
			}
			continue
		}
		delete(objects, e.Key)
		if size != e.Size {
			fmt.Fprintf(out, "conflict %q size=%d expected=%d\n", e.Key, size, e.Size)
			problems++
		} else if err := t.verify(ctx, e, file); err != nil {
			fmt.Fprintf(out, "unverified %q: %v\n", e.Key, err)
			problems++
		} else {
			verified++
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
	}
	for key := range objects {
		fmt.Fprintf(out, "extra %q\n", key)
		problems++
	}
	if problems > 0 {
		return fmt.Errorf("preflight failed: problems=%d verified=%d missing=%d", problems, verified, len(missing))
	}
	if len(missing) > 0 && opts.Mode != "apply" {
		return errors.New("copy requires apply mode")
	}
	for _, e := range missing {
		data, err := read(files, e.Key)
		if err != nil {
			return fmt.Errorf("source %q: %w", e.Key, err)
		}
		if digest(data) != e.SHA256 {
			return fmt.Errorf("source changed: %q", e.Key)
		}
		if err := t.copyMissing(ctx, e, data, filepath.Join(tmp, "upload")); err != nil {
			return fmt.Errorf("conditional PUT %q: %w", e.Key, err)
		}
		copied++
		fmt.Fprintf(out, "created %q\n", e.Key)
		if err := t.verify(ctx, e, file); err != nil {
			return fmt.Errorf("verify %q: %w", e.Key, err)
		}
		verified++
	}
	final, err := t.list(ctx)
	if err != nil {
		return err
	}
	if len(final) != len(entries) {
		return errors.New("remote count changed")
	}
	for _, e := range entries {
		if final[e.Key] != e.Size {
			return fmt.Errorf("remote inventory changed: %q", e.Key)
		}
	}
	after, err := inventory(ctx, db.DB, files, logical, t.Prefix)
	if err != nil {
		return err
	}
	plan.Entries = after
	current, err := json.Marshal(plan)
	if err != nil {
		return err
	}
	if digest(current) != id {
		return errors.New("source changed during migration, review a fresh plan")
	}
	_, err = fmt.Fprintf(out, "plan=%s verified=%d bytes=%d created=%d\n", id, verified, total, copied)
	return err
}
