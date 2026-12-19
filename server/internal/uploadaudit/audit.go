// Package uploadaudit reconciles local uploads with a fixed SQLite schema.
package uploadaudit

import (
	"database/sql"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/url"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"checkin/server/internal/accountdeletion"
	"checkin/server/internal/uploads"
	"golang.org/x/sys/unix"
)

const live = "uploads"
const held = ".upload-quarantine"
const token = "[A-Z2-7]{26}"

var generated = regexp.MustCompile(`^(users/[1-9][0-9]*/cars/[1-9][0-9]*)/(car-(studio-)?` + token + `|attachments/att-` + token + `\.(jpg|png|webp|pdf)|symptoms/` + token + `\.(jpg|png|webp|ogg|mp3|wav|m4a|mp4)|parking/` + token + `\.(jpg|png|webp))$`)

func Run(dir, mode, approve string, ring *uploads.KeyRing, out io.Writer) error {
	write := mode == "quarantine" || mode == "restore"
	if (!write && (mode != "report" || approve != "")) || (write && len(approve) != 64) {
		return errors.New("expected report or explicit quarantine/restore with -approve SHA256")
	}
	real, err := filepath.EvalSymlinks(dir)
	if err != nil || !filepath.IsAbs(dir) || dir != real || dir == "/" {
		return errors.New("use absolute canonical DATA_DIR without symlinks")
	}
	root, err := unix.Open(dir, unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_RDONLY|unix.O_CLOEXEC, 0)
	if err != nil {
		return err
	}
	defer unix.Close(root)
	if _, kind, err := inspect(root, "."); err != nil || kind != unix.S_IFDIR {
		return errors.New("unsafe DATA_DIR")
	}
	query := "mode=ro"
	if write {
		lock, err := unix.Openat(root, ".maintenance.lock", unix.O_RDWR|unix.O_NOFOLLOW|unix.O_CLOEXEC|unix.O_NONBLOCK, 0)
		if err != nil {
			return err
		}
		defer unix.Close(lock)
		if err := unix.Flock(lock, unix.LOCK_EX|unix.LOCK_NB); err != nil {
			return fmt.Errorf("stop all server processes: %w", err)
		}
		var st unix.Stat_t
		id, kind, err := inspect(root, ".maintenance.lock")
		if err != nil || kind != unix.S_IFREG || unix.Fstat(lock, &st) != nil || id.ino != st.Ino || id.dev != uint64(st.Dev) {
			return errors.New("unsafe maintenance lock")
		}
		query = "mode=rw&_txlock=immediate"
	}
	for _, name := range []string{"checkin.sqlite", "checkin.sqlite-wal", "checkin.sqlite-shm", "checkin.sqlite-journal"} {
		_, kind, err := inspect(root, name)
		if name != "checkin.sqlite" && errors.Is(err, unix.ENOENT) {
			continue
		}
		if err != nil || kind != unix.S_IFREG {
			return fmt.Errorf("missing or unsafe %s", name)
		}
	}
	dsn := url.URL{Scheme: "file", Path: filepath.Join(dir, "checkin.sqlite"), RawQuery: query}
	db, err := sql.Open("sqlite", dsn.String())
	if err != nil {
		return err
	}
	defer db.Close()
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	c, err := readCatalog(tx)
	if err != nil {
		return err
	}
	if write {
		if _, kind, err := inspect(root, accountdeletion.RegistryName); err != nil || kind != unix.S_IFREG {
			return errors.New("missing or unsafe deletion registry")
		}
		if err := checkDeletions(tx, filepath.Join(dir, accountdeletion.RegistryName)); err != nil {
			return err
		}
	}
	return c.reconcile(root, mode, approve, ring, out)
}

func (c catalog) reconcile(root int, mode, approve string, ring *uploads.KeyRing, out io.Writer) error {
	current, quarantine := inventory{}, inventory{}
	for _, store := range []struct {
		name  string
		files inventory
	}{{live, current}, {held, quarantine}} {
		fd, err := directory(root, store.name, false)
		if store.name == held && errors.Is(err, unix.ENOENT) {
			continue
		}
		if err != nil {
			return err
		}
		err = store.files.scan(fd, ".", out)
		unix.Close(fd)
		if err != nil {
			return err
		}
	}
	// Protect case aliases even on case-insensitive volumes.
	protected := make(map[string]bool, len(c.refs))
	for _, key := range slices.Sorted(maps.Keys(c.refs)) {
		protected[strings.ToUpper(key)] = true
		id, found := current[key]
		size := id.size
		if found {
			var err error
			size, err = attachmentSize(root, key, id, ring)
			switch {
			case errors.Is(err, uploads.ErrMissingKey):
				fmt.Fprintf(out, "unverified-encrypted %q: %v\n", key, err)
				continue
			case err != nil:
				fmt.Fprintf(out, "unreadable-upload %q: %v\n", key, err)
				continue
			}
		}
		for _, r := range c.refs[key] {
			if !found {
				fmt.Fprintf(out, "missing-or-unsafe %s %q\n", r.kind, key)
			} else if size == 0 || r.size.Valid && r.size.Int64 != size {
				expected := "nonzero"
				if r.size.Valid {
					expected = fmt.Sprint(r.size.Int64)
				}
				fmt.Fprintf(out, "size-mismatch %s %q actual=%d expected=%s\n", r.kind, key, size, expected)
			}
		}
	}
	for _, action := range []struct {
		mode, from, to string
		files, other   inventory
	}{
		{"quarantine", live, held, current, quarantine}, {"restore", held, live, quarantine, current},
	} {
		for _, key := range slices.Sorted(maps.Keys(action.files)) {
			if action.from == live && (protected[strings.ToUpper(key)] || key == uploads.EncryptionMarker) {
				continue
			}
			match := generated.FindStringSubmatch(key)
			if match == nil || !c.cars[match[1]] {
				fmt.Fprintf(out, "unmanaged %s %q\n", action.from, key)
				continue
			}
			if _, exists := action.other[key]; exists {
				fmt.Fprintf(out, "conflict %q\n", key)
				continue
			}
			id := action.files[key]
			digest, err := approval(root, action.mode, action.from+"/"+key, id)
			if err != nil {
				return err
			}
			fmt.Fprintf(out, "%s %q bytes=%d approve=%s\n", action.mode, key, id.size, digest)
			if mode == action.mode && approve == digest {
				if err := move(root, action.from, action.to, key, id); err != nil {
					return err
				}
				_, err = fmt.Fprintf(out, "moved %q to %s\n", key, action.to)
				return err
			}
		}
	}
	if mode != "report" {
		return errors.New("no matching approved action, repeat report")
	}
	_, err := fmt.Fprintf(out, "references=%d uploads=%d quarantined=%d\n", len(c.refs), len(current), len(quarantine))
	return err
}

func attachmentSize(root int, key string, id identity, ring *uploads.KeyRing) (int64, error) {
	file, _, err := openInventoried(root, live+"/"+key, id)
	if err != nil {
		return 0, err
	}
	defer file.Close()
	size, encrypted, err := uploads.EncryptedSize(file, key, ring)
	if err == nil && !encrypted {
		return id.size, nil
	}
	return size, err
}
