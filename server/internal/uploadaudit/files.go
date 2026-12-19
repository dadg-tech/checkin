package uploadaudit

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"strings"

	"golang.org/x/sys/unix"
)

type identity struct {
	dev, ino uint64
	size     int64
	mtime    unix.Timespec
}

func inspect(parent int, name string) (identity, uint32, error) {
	var st unix.Stat_t
	if err := unix.Fstatat(parent, name, &st, unix.AT_SYMLINK_NOFOLLOW); err != nil {
		return identity{}, 0, err
	}
	kind := uint32(st.Mode) & unix.S_IFMT
	if st.Uid != uint32(os.Geteuid()) || st.Mode&0022 != 0 || (kind == unix.S_IFREG && st.Nlink != 1) {
		kind = 0
	}
	return identity{uint64(st.Dev), st.Ino, st.Size, st.Mtim}, kind, nil
}

// Pin each component. Only create private directories below the selected root.
func directory(root int, rel string, create bool) (int, error) {
	fd, err := unix.Dup(root)
	if err != nil {
		return -1, err
	}
	base, _, err := inspect(root, ".")
	if err != nil {
		unix.Close(fd)
		return -1, err
	}
	if rel == "." {
		return fd, nil
	}
	for part := range strings.SplitSeq(rel, "/") {
		if create {
			if err := unix.Mkdirat(fd, part, 0700); err != nil && !errors.Is(err, unix.EEXIST) {
				unix.Close(fd)
				return -1, err
			}
		}
		next, err := unix.Openat(fd, part, unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_RDONLY|unix.O_CLOEXEC, 0)
		unix.Close(fd)
		if err != nil {
			return -1, err
		}
		fd = next
		child, kind, err := inspect(fd, ".")
		if err != nil || kind != unix.S_IFDIR || child.dev != base.dev {
			unix.Close(fd)
			return -1, errors.New("unsafe directory")
		}
	}
	return fd, nil
}

type inventory map[string]identity

func (files inventory) scan(root int, dir string, out io.Writer) error {
	fd, err := directory(root, dir, false)
	if err != nil {
		return err
	}
	f := os.NewFile(uintptr(fd), dir)
	defer f.Close()
	names, err := f.Readdirnames(-1)
	if err != nil {
		return err
	}
	for _, name := range names {
		key := path.Join(dir, name)
		id, kind, err := inspect(fd, name)
		if err != nil {
			return err
		}
		switch kind {
		case unix.S_IFDIR:
			if err := files.scan(root, key, out); err != nil {
				return err
			}
		case unix.S_IFREG:
			files[key] = id
		default:
			fmt.Fprintf(out, "unsafe %q\n", key)
		}
	}
	return nil
}

func openInventoried(root int, key string, id identity) (*os.File, unix.Stat_t, error) {
	fd, err := directory(root, path.Dir(key), false)
	if err != nil {
		return nil, unix.Stat_t{}, err
	}
	defer unix.Close(fd)
	raw, err := unix.Openat(fd, path.Base(key), unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_NONBLOCK|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, unix.Stat_t{}, err
	}
	file := os.NewFile(uintptr(raw), key)
	var st unix.Stat_t
	if err := unix.Fstat(raw, &st); err != nil {
		file.Close()
		return nil, st, err
	}
	if uint64(st.Dev) != id.dev || st.Ino != id.ino || st.Nlink != 1 || st.Mode&unix.S_IFMT != unix.S_IFREG ||
		st.Size != id.size || st.Mtim != id.mtime {
		file.Close()
		return nil, st, errors.New("source changed")
	}
	return file, st, nil
}

func approval(root int, mode, key string, id identity) (string, error) {
	file, st, err := openInventoried(root, key, id)
	if err != nil {
		return "", err
	}
	defer file.Close()
	h := sha256.New()
	fmt.Fprintf(h, "%s %q %v %v\n", mode, key, id, st.Ctim)
	n, err := io.Copy(h, file)
	if err != nil {
		return "", err
	}
	var after unix.Stat_t
	if err := unix.Fstat(int(file.Fd()), &after); err != nil {
		return "", err
	}
	if st.Ctim != after.Ctim || n != id.size {
		return "", errors.New("size changed")
	}
	return fmt.Sprintf("%x", h.Sum(nil)), nil
}

func move(root int, from, to, key string, id identity) error {
	src, err := directory(root, path.Join(from, path.Dir(key)), false)
	if err != nil {
		return err
	}
	defer unix.Close(src)
	dst, err := directory(root, path.Join(to, path.Dir(key)), true)
	if err != nil {
		return err
	}
	defer unix.Close(dst)
	name := path.Base(key)
	current, kind, err := inspect(src, name)
	if err != nil || kind != unix.S_IFREG || current != id {
		return errors.New("source changed before rename")
	}
	if err := renameExclusive(src, dst, name); err != nil {
		return err
	}
	current, kind, err = inspect(dst, name)
	if err != nil || kind != unix.S_IFREG || current != id {
		return errors.New("unexpected destination after rename, inspect manually")
	}
	return errors.Join(unix.Fsync(dst), unix.Fsync(src))
}
