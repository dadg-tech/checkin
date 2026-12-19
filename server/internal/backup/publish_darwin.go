package backup

import "golang.org/x/sys/unix"

func publishNewDirectory(from, to string) error {
	return unix.RenamexNp(from, to, unix.RENAME_EXCL)
}
