package httpapi

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestHostSnapshot(t *testing.T) {
	t.Parallel()
	p := filepath.Join(t.TempDir(), "status.json")
	if readHostSnapshot(p) != nil {
		t.Fatal("missing snapshot")
	}
	for _, raw := range []string{"{", "{}", strings.Repeat(" ", 16385) + `{"checkedAt":1,"history":[]}`} {
		if err := os.WriteFile(p, []byte(raw), 0600); err != nil {
			t.Fatal(err)
		}
		if readHostSnapshot(p) != nil {
			t.Fatal("invalid snapshot")
		}
	}
	raw := `{"checkedAt":123,"backupOK":true,"history":[{"at":123,"requests":4,"errors":1,"token":"secret"}],"path":"secret","memoryPercent":null}`
	if err := os.WriteFile(p, []byte(raw), 0600); err != nil {
		t.Fatal(err)
	}
	h := readHostSnapshot(p)
	if h == nil || !h.BackupOK || len(h.History) != 1 || h.History[0].Errors != 1 {
		t.Fatalf("bad snapshot: %+v", h)
	}
	b, err := json.Marshal(h)
	if err != nil || strings.Contains(string(b), "secret") {
		t.Fatal("unexpected dashboard fields")
	}
}
