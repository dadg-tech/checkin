package maintenancelock

import (
	"fmt"
	"os"
	"syscall"
)

const Filename = ".maintenance.lock"

func Acquire(path string, mode int) (*os.File, error) {
	lock, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(lock.Fd()), mode|syscall.LOCK_NB); err != nil {
		lock.Close()
		return nil, fmt.Errorf("stop the server and other maintenance commands before using this data directory: %w", err)
	}
	return lock, nil
}
