package domain_test

import (
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// Inspect production imports without loading dependencies or opening a DB.
// HTTP mounts the MCP endpoint, so that adapter edge is intentional.
func TestBackendImportBoundaries(t *testing.T) {
	t.Parallel()
	adapters := map[string]bool{"httpapi": true, "garagemcp": true, "botchat": true, "partnerbot": true}
	files := token.NewFileSet()
	err := filepath.WalkDir("..", func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		rel, err := filepath.Rel("..", path)
		if err != nil {
			return err
		}
		from, _, _ := strings.Cut(filepath.ToSlash(rel), "/")
		if from != "domain" && from != "app" && from != "store" && !adapters[from] {
			return nil
		}
		file, err := parser.ParseFile(files, path, nil, parser.ImportsOnly)
		if err != nil {
			return err
		}
		for _, spec := range file.Imports {
			name, err := strconv.Unquote(spec.Path.Value)
			if err != nil {
				return err
			}
			local, ok := strings.CutPrefix(name, "checkin/server/internal/")
			if from == "app" {
				// Application scenarios may depend on domain and each other,
				// but not persistence, transport packages or external SDKs.
				first, _, _ := strings.Cut(name, "/")
				if strings.HasPrefix(name, "database/sql") || strings.HasPrefix(name, "net/http") ||
					(!ok && (strings.Contains(first, ".") || first == "checkin")) {
					t.Errorf("%s: forbidden application dependency %s", files.Position(spec.Pos()), name)
				}
			}
			if !ok {
				continue
			}
			to, _, _ := strings.Cut(local, "/")
			if from == to || (from == "httpapi" && to == "garagemcp") {
				continue
			}
			if from == "domain" || (from == "app" && to != "domain") || adapters[to] {
				t.Errorf("%s: forbidden backend dependency %s -> %s", files.Position(spec.Pos()), from, to)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
