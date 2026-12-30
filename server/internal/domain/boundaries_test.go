package domain_test

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// Inspect backend imports without loading dependencies or opening a DB.
// HTTP mounts the MCP endpoint, so that adapter edge is intentional.
func TestBackendImportBoundaries(t *testing.T) {
	t.Parallel()
	adapters := map[string]bool{"httpapi": true, "garagemcp": true, "botchat": true, "partnerbot": true}
	noSQL := map[string]bool{"domain": true, "app": true, "auth": true, "reminders": true, "webhooks": true}
	// Retire these inverted dependencies as store callers move out of app.
	storeAppImports := map[string][]string{
		"store/expense_details.go": {"app/expenses"},
		"store/expense_mcp.go":     {"app/expenses"},
		"store/expenses.go":        {"app/expenses"},
		"store/family.go":          {"app/caraccess", "app/invitations"},
		"store/garage.go":          {"app/garage"},
		"store/handoff.go":         {"app/maintenance"},
		"store/intake.go":          {"app/maintenance"},
		"store/invites.go":         {"app/invitations"},
		"store/issues.go":          {"app/maintenance"},
		"store/maintenance.go":     {"app/maintenance"},
		"store/mcp_actions.go":     {"app/maintenance"},
		"store/mcp_car.go":         {"app/garage"},
		"store/mcp_management.go":  {"app/maintenance"},
		"store/onboarding.go":      {"app/maintenance"},
		"store/pilot_confirm.go":   {"app/maintenance"},
		"store/pilot_payments.go":  {"app/maintenance"},
		"store/reminder_outbox.go": {"app/reminders"},
		"store/reminders.go":       {"app/reminders"},
		"store/service_logs.go":    {"app/maintenance"},
		"store/work_orders.go":     {"app/maintenance"},
	}
	seenStoreAppImports := make(map[string][]string, len(storeAppImports))
	files := token.NewFileSet()
	err := filepath.WalkDir("..", func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() || !strings.HasSuffix(path, ".go") {
			return nil
		}
		rel, err := filepath.Rel("..", path)
		if err != nil {
			return err
		}
		rel = filepath.ToSlash(rel)
		from, _, _ := strings.Cut(rel, "/")
		fromOwnership := strings.HasPrefix(rel, "app/ownership/")
		isTest := strings.HasSuffix(rel, "_test.go")
		if isTest && from != "store" && !fromOwnership {
			return nil
		}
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
			to, _, _ := strings.Cut(local, "/")
			if from == "store" && ok && to == "app" {
				if !slices.Contains(storeAppImports[rel], local) {
					t.Errorf("%s: forbidden store dependency %s", files.Position(spec.Pos()), name)
				} else {
					seenStoreAppImports[rel] = append(seenStoreAppImports[rel], local)
				}
			}
			if isTest && from == "store" {
				continue
			}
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
			if fromOwnership && ((ok && local != "domain") || name == "C") {
				t.Errorf("%s: forbidden ownership dependency %s", files.Position(spec.Pos()), name)
				continue
			}
			if !ok {
				continue
			}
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
	for path, allowed := range storeAppImports {
		for _, name := range allowed {
			if !slices.Contains(seenStoreAppImports[path], name) {
				t.Errorf("%s: remove stale store import %s from the allowlist", path, name)
			}
		}
	}
}
