package domain_test

import (
	"go/ast"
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
	noSQL := map[string]bool{"domain": true, "app": true, "auth": true, "reminders": true, "webhooks": true}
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
		mode := parser.ImportsOnly
		if from == "ops" {
			mode = 0
		}
		file, err := parser.ParseFile(files, path, nil, mode)
		if err != nil {
			return err
		}
		for _, spec := range file.Imports {
			name, err := strconv.Unquote(spec.Path.Value)
			if err != nil {
				return err
			}
			local, ok := strings.CutPrefix(name, "checkin/server/internal/")
			if noSQL[from] && (name == "database/sql" || strings.HasPrefix(name, "database/sql/")) {
				t.Errorf("%s: forbidden %s dependency %s", files.Position(spec.Pos()), from, name)
			}
			if from == "auth" && (name == "github.com/alexedwards/scs/sqlite3store" || name == "github.com/alexedwards/scs/postgresstore") {
				t.Errorf("%s: forbidden auth session driver %s", files.Position(spec.Pos()), name)
			}
			if from == "app" || from == "domain" {
				// Application and domain code must not depend on persistence,
				// transport packages or external SDKs.
				first, _, _ := strings.Cut(name, "/")
				if strings.HasPrefix(name, "net/http") ||
					(!ok && (strings.Contains(first, ".") || first == "checkin")) {
					t.Errorf("%s: forbidden %s dependency %s", files.Position(spec.Pos()), from, name)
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
		if from == "ops" {
			// Ops accepts SQL handles for pool metrics. Check selectors even when
			// a handle was inferred from a function return or a struct field.
			ast.Inspect(file, func(node ast.Node) bool {
				selector, ok := node.(*ast.SelectorExpr)
				if ok {
					switch selector.Sel.Name {
					case "Query", "QueryContext", "QueryRow", "QueryRowContext", "Exec", "ExecContext",
						"Begin", "BeginTx", "Prepare", "PrepareContext", "Conn":
						t.Errorf("%s: ops must not use %s for SQL execution", files.Position(selector.Sel.Pos()), selector.Sel.Name)
					}
				}
				return true
			})
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
