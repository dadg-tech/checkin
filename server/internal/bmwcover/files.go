package bmwcover

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

var versionPattern = regexp.MustCompile(`^v[0-9]+$`)

func AssetURL(base, catalogID, kind string) string {
	path := "/assets/bmw-covers/" + Version + "/" + catalogID + "/" + kind + ".webp"
	base = strings.TrimRight(strings.TrimSpace(base), "/")
	if base == "" {
		return path
	}
	return base + path
}

func FilePath(root, version, id, name string) (string, error) {
	if !versionPattern.MatchString(version) || !idPattern.MatchString(id) || (name != "card.webp" && name != "share.webp") {
		return "", os.ErrNotExist
	}
	root = filepath.Clean(root)
	full := filepath.Join(root, version, id, name)
	rel, err := filepath.Rel(root, full)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", os.ErrNotExist
	}
	return full, nil
}
