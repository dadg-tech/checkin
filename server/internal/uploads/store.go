// Package uploads stores file contents under the relative slash-separated keys
// used by the database and backup archives. Callers authorize the owning record.
package uploads

import (
	"errors"
	"io"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

var ErrTooLarge = errors.New("attachment exceeds max size")

// File supports both range downloads and bounded preview decoding.
type File interface {
	io.ReadSeekCloser
	io.ReaderAt
}

type Store interface {
	// Put atomically publishes a complete file and syncs it before returning success.
	Put(key string, src io.Reader, maxBytes int64) (int64, error)
	Open(key string) (File, error)
	// Delete succeeds if the key is already absent.
	Delete(key string) error
}

// ExtensionForContentType returns the file extension for a supported upload MIME type.
func ExtensionForContentType(contentType string) string {
	switch contentType {
	case "image/jpeg":
		return ".jpg"
	case "image/png":
		return ".png"
	case "image/webp":
		return ".webp"
	case "application/pdf":
		return ".pdf"
	case "audio/mpeg":
		return ".mp3"
	case "audio/mp4":
		return ".m4a"
	case "audio/ogg":
		return ".ogg"
	case "audio/webm":
		return ".webm"
	case "audio/wav":
		return ".wav"
	case "video/mp4":
		return ".mp4"
	case "video/webm":
		return ".webm"
	case "video/quicktime":
		return ".mov"
	default:
		return ""
	}
}

// DisplayName sanitizes an upload name for display and Content-Disposition.
func DisplayName(name, contentType string) string {
	base := filepath.Base(strings.TrimSpace(name))
	if base == "" || base == "." || base == "/" || base == `\` {
		return "receipt" + ExtensionForContentType(contentType)
	}
	var b strings.Builder
	for _, r := range base {
		if r < 32 || r == '"' || r == '\\' || r == '/' || r == ';' {
			continue
		}
		b.WriteRune(r)
	}
	out := strings.TrimSpace(b.String())
	if out == "" {
		return "receipt" + ExtensionForContentType(contentType)
	}
	if utf8.RuneCountInString(out) > 120 {
		out = string([]rune(out)[:120])
	}
	return out
}
