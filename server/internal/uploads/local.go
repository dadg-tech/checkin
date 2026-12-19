package uploads

import (
	"crypto/rand"
	"errors"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
)

type local struct{ dir string }

func NewLocal(dir string) Store { return local{dir: dir} }

// Pin each directory while descending. A restored symlink must not redirect
// even to another car inside the same uploads root.
func (l local) parent(key string, create bool) (*os.Root, string, error) {
	if !fs.ValidPath(key) || key == "." || strings.Contains(key, "\\") || !filepath.IsLocal(filepath.FromSlash(key)) {
		return nil, "", fs.ErrInvalid
	}
	if create {
		if err := os.MkdirAll(l.dir, 0700); err != nil {
			return nil, "", err
		}
	}
	root, err := os.OpenRoot(l.dir)
	if err != nil {
		return nil, "", err
	}
	dir, name := path.Split(key)
	for segment := range strings.SplitSeq(strings.TrimSuffix(dir, "/"), "/") {
		if segment == "" {
			break
		}
		next, err := child(root, segment, create)
		root.Close()
		if err != nil {
			return nil, "", err
		}
		root = next
	}
	return root, name, nil
}

func child(root *os.Root, name string, create bool) (*os.Root, error) {
	info, err := root.Lstat(name)
	if create && errors.Is(err, fs.ErrNotExist) {
		if err := root.Mkdir(name, 0700); err != nil && !errors.Is(err, fs.ErrExist) {
			return nil, err
		}
		info, err = root.Lstat(name)
	}
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, fs.ErrInvalid
	}
	next, err := root.OpenRoot(name)
	if err != nil {
		return nil, err
	}
	opened, err := next.Stat(".")
	if err != nil || !os.SameFile(info, opened) {
		next.Close()
		return nil, fs.ErrInvalid
	}
	return next, nil
}

func (l local) Open(key string) (File, error) {
	root, name, err := l.parent(key, false)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	info, err := root.Lstat(name)
	if err != nil || !info.Mode().IsRegular() {
		return nil, fs.ErrNotExist
	}
	file, err := root.Open(name)
	if err != nil {
		return nil, err
	}
	opened, err := file.Stat()
	if err != nil || !os.SameFile(info, opened) {
		file.Close()
		return nil, fs.ErrNotExist
	}
	return file, nil
}

func (l local) Put(key string, src io.Reader, maxBytes int64) (int64, error) {
	root, name, err := l.parent(key, true)
	if err != nil {
		return 0, err
	}
	defer root.Close()
	tmp := ".att-upload-" + rand.Text()
	file, err := root.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return 0, err
	}
	defer root.Remove(tmp)
	written, err := io.Copy(file, io.LimitReader(src, maxBytes+1))
	if err == nil && written > maxBytes {
		err = ErrTooLarge
	}
	if err == nil {
		err = file.Sync()
	}
	if err = errors.Join(err, file.Close()); err != nil {
		return 0, err
	}
	dir, err := root.Open(".")
	if err != nil {
		return 0, err
	}
	defer dir.Close()
	if err := root.Rename(tmp, name); err != nil {
		return 0, err
	}
	if err := dir.Sync(); err != nil {
		return 0, err
	}
	return written, nil
}

func (l local) Delete(key string) error {
	root, name, err := l.parent(key, false)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer root.Close()
	info, err := root.Lstat(name)
	if err == nil {
		if info.IsDir() {
			return fs.ErrInvalid
		}
		err = root.Remove(name)
	}
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	return err
}
