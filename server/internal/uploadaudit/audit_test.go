package uploadaudit

import (
	"bytes"
	"database/sql"
	"path/filepath"
	"strings"
	"testing"

	"checkin/server/internal/uploads"
	"golang.org/x/sys/unix"
)

func TestAuditEncryptedSize(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	const key = "attachments/receipt.pdf"
	ring := &uploads.KeyRing{ActiveID: "test", Keys: map[string][32]byte{"test": {1}}}
	store := uploads.WrapEncrypted(uploads.NewLocal(filepath.Join(dir, live)), ring)
	if _, err := store.Put(key, strings.NewReader("sample"), 6); err != nil {
		t.Fatal(err)
	}
	root, err := unix.Open(dir, unix.O_DIRECTORY|unix.O_RDONLY|unix.O_CLOEXEC, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer unix.Close(root)
	c := catalog{refs: map[string][]reference{
		key: {{kind: "attachment", size: sql.NullInt64{Int64: 6, Valid: true}}},
	}}
	for _, tc := range []struct {
		name string
		ring *uploads.KeyRing
		want string
	}{
		{"no keys", nil, "unverified-encrypted"},
		{"correct keys", ring, ""},
		{"incorrect keys", &uploads.KeyRing{Keys: map[string][32]byte{"test": {2}}}, "unreadable-upload"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var out bytes.Buffer
			if err := c.reconcile(root, "report", "", tc.ring, &out); err != nil {
				t.Fatal(err)
			}
			report := out.String()
			if strings.Contains(report, "size-mismatch") ||
				strings.Contains(report, "unverified-encrypted") != (tc.want == "unverified-encrypted") ||
				strings.Contains(report, "unreadable-upload") != (tc.want == "unreadable-upload") {
				t.Fatal(report)
			}
		})
	}
}
