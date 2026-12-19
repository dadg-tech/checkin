//go:build !darwin && !linux

package backup

import "errors"

func publishNewDirectory(from, to string) error {
	return errors.New("atomic new-instance restore requires Linux or macOS")
}
