package httpapi

import (
	"encoding/json"
	"io"
	"os"
)

// Only numeric samples and flags cross the host boundary. Never forward raw
// monitor state, backup paths, webhook URLs or container logs.
type hostSnapshot struct {
	CheckedAt     int64    `json:"checkedAt"`
	BackupAt      int64    `json:"backupAt,omitempty"`
	BackupOK      bool     `json:"backupOK"`
	SupportOK     bool     `json:"supportOK"`
	MonitorOK     *bool    `json:"monitorOK,omitempty"`
	ActiveAlerts  int      `json:"activeAlerts"`
	PendingAlerts int      `json:"pendingAlerts"`
	DiskPercent   float64  `json:"diskPercent"`
	MemoryPercent *float64 `json:"memoryPercent,omitempty"`
	LoadPerCore   *float64 `json:"loadPerCore,omitempty"`
	History       []struct {
		At       int64  `json:"at"`
		Requests uint64 `json:"requests"`
		Errors   uint64 `json:"errors"`
	} `json:"history"`
}

func readHostSnapshot(path string) *hostSnapshot {
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	const maxSize = 16384
	raw, err := io.ReadAll(io.LimitReader(f, maxSize+1))
	var h hostSnapshot
	if err != nil || len(raw) > maxSize || json.Unmarshal(raw, &h) != nil || h.CheckedAt <= 0 || h.History == nil || len(h.History) > 12 || h.DiskPercent < 0 || h.DiskPercent > 100 {
		return nil
	}
	return &h
}
