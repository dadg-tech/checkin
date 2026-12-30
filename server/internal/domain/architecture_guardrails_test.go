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
	"time"

	"checkin/server/internal/domain"
)

const storeImportPath = "checkin/server/internal/store"

// Lightweight AST guardrails that keep the backend decomposition from
// regressing. They parse source without type-checking or opening a DB.
func TestHTTPAPIModulesDoNotHoldGodStores(t *testing.T) {
	t.Parallel()
	files := token.NewFileSet()
	paths, err := filepath.Glob("../httpapi/*.go")
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range paths {
		if strings.HasSuffix(path, "_test.go") {
			continue
		}
		file, err := parser.ParseFile(files, path, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		storeAliases := importAliases(file, storeImportPath)
		if len(storeAliases) == 0 {
			continue
		}
		for _, decl := range file.Decls {
			gen, ok := decl.(*ast.GenDecl)
			if !ok || gen.Tok != token.TYPE {
				continue
			}
			for _, spec := range gen.Specs {
				ts, ok := spec.(*ast.TypeSpec)
				if !ok {
					continue
				}
				if ts.Name.Name != "API" && !strings.HasSuffix(ts.Name.Name, "API") {
					continue
				}
				st, ok := ts.Type.(*ast.StructType)
				if !ok {
					continue
				}
				for _, field := range st.Fields.List {
					if isGodStoreType(field.Type, storeAliases) {
						t.Errorf("%s: %s must not hold %s; use a narrow port", files.Position(field.Pos()), ts.Name.Name, godStoreName(field.Type))
					}
				}
			}
		}
	}
}

func TestHTTPAPINoRuntimePortTypeAssertions(t *testing.T) {
	t.Parallel()
	files := token.NewFileSet()
	paths, err := filepath.Glob("../httpapi/*.go")
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range paths {
		if strings.HasSuffix(path, "_test.go") {
			continue
		}
		file, err := parser.ParseFile(files, path, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		ast.Inspect(file, func(node ast.Node) bool {
			assertion, ok := node.(*ast.TypeAssertExpr)
			if !ok {
				return true
			}
			for expression := range ast.Preorder(assertion.X) {
				call, ok := expression.(*ast.CallExpr)
				if !ok {
					continue
				}
				if name, ok := ast.Unparen(call.Fun).(*ast.Ident); ok && name.Name == "carRequest" {
					t.Errorf("%s: inject a car-scoped port instead of asserting a type on carRequest", files.Position(assertion.Pos()))
					break
				}
			}
			return true
		})
	}
}

func importAliases(file *ast.File, targetPath string) map[string]bool {
	aliases := make(map[string]bool)
	for _, imp := range file.Imports {
		path, err := strconv.Unquote(imp.Path.Value)
		if err != nil || path != targetPath {
			continue
		}
		if imp.Name == nil {
			aliases[filepath.Base(targetPath)] = true
			continue
		}
		if imp.Name.Name != "_" {
			aliases[imp.Name.Name] = true
		}
	}
	return aliases
}

func isGodStoreType(expr ast.Expr, storeAliases map[string]bool) bool {
	if star, ok := expr.(*ast.StarExpr); ok {
		expr = star.X
	}
	sel, ok := expr.(*ast.SelectorExpr)
	if !ok {
		return false
	}
	pkg, ok := sel.X.(*ast.Ident)
	if !ok || !storeAliases[pkg.Name] {
		return false
	}
	return sel.Sel.Name == "Store" || sel.Sel.Name == "CarStore"
}

func godStoreName(expr ast.Expr) string {
	if star, ok := expr.(*ast.StarExpr); ok {
		expr = star.X
	}
	if sel, ok := expr.(*ast.SelectorExpr); ok {
		return "store." + sel.Sel.Name
	}
	return "store type"
}

func TestStoreAndCarStoreDoNotAccumulateMethods(t *testing.T) {
	t.Parallel()
	files := token.NewFileSet()
	paths, err := filepath.Glob("../store/*.go")
	if err != nil {
		t.Fatal(err)
	}
	const maxCarCoreMethods = 54
	carCoreMethods := 0
	allowedStoreMethods := map[string]bool{
		"Dialect":            true,
		"IsPostgres":         true,
		"Target":             true,
		"Database":           true,
		"SetOwnerTelegramID": true,
		"SetCovers":          true,
		"HealthCheck":        true,
	}
	for _, path := range paths {
		if strings.HasSuffix(path, "_test.go") {
			continue
		}
		file, err := parser.ParseFile(files, path, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		for _, decl := range file.Decls {
			fn, ok := decl.(*ast.FuncDecl)
			if !ok || fn.Recv == nil || len(fn.Recv.List) == 0 {
				continue
			}
			recv := receiverName(fn.Recv.List[0].Type)
			switch recv {
			case "Store":
				if filepath.Base(path) != "store_core_repos.go" || !allowedStoreMethods[fn.Name.Name] {
					t.Errorf("%s: method %s on *Store is not an allowlisted nil-safe forwarder; add it to a domain repository", files.Position(fn.Pos()), fn.Name.Name)
				}
			case "carCore":
				carCoreMethods++
				if fn.Name.IsExported() {
					t.Errorf("%s: exported method %s on carCore is not allowed; add it to a domain repository", files.Position(fn.Pos()), fn.Name.Name)
				}
			case "CarStore":
				t.Errorf("%s: method %s on *CarStore is not allowed; add it to a domain repository", files.Position(fn.Pos()), fn.Name.Name)
			}
		}
	}
	if carCoreMethods > maxCarCoreMethods {
		t.Errorf("carCore has %d methods, limit is %d; move domain-specific methods to their repositories", carCoreMethods, maxCarCoreMethods)
	}
}

func receiverName(expr ast.Expr) string {
	if star, ok := ast.Unparen(expr).(*ast.StarExpr); ok {
		expr = star.X
	}
	if id, ok := ast.Unparen(expr).(*ast.Ident); ok {
		return id.Name
	}
	return ""
}

func TestNoStoreOrCarStoreEmbeddingLeaks(t *testing.T) {
	t.Parallel()
	files := token.NewFileSet()
	paths, err := filepath.Glob("../store/*.go")
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range paths {
		if strings.HasSuffix(path, "_test.go") {
			continue
		}
		file, err := parser.ParseFile(files, path, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		ast.Inspect(file, func(node ast.Node) bool {
			st, ok := node.(*ast.StructType)
			if !ok {
				return true
			}
			for _, field := range st.Fields.List {
				switch receiverName(field.Type) {
				case "CarStore":
					t.Errorf("%s: struct must not hold CarStore; use a domain repository or carCore", files.Position(field.Pos()))
				case "Store":
					if len(field.Names) == 0 {
						t.Errorf("%s: struct must not embed Store", files.Position(field.Pos()))
					}
				}
			}
			return true
		})
	}
}

func TestBackendConfigurationIsInjected(t *testing.T) {
	t.Parallel()
	for _, pkg := range []string{"store", "httpapi"} {
		files := token.NewFileSet()
		err := filepath.WalkDir(filepath.Join("..", pkg), func(path string, entry fs.DirEntry, err error) error {
			if err != nil || entry.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
				return err
			}
			file, err := parser.ParseFile(files, path, nil, 0)
			if err != nil {
				return err
			}
			osAliases := importAliases(file, "os")
			for node := range ast.Preorder(file) {
				call, ok := node.(*ast.CallExpr)
				if !ok {
					continue
				}
				name := ""
				switch fun := ast.Unparen(call.Fun).(type) {
				case *ast.SelectorExpr:
					if ident, ok := ast.Unparen(fun.X).(*ast.Ident); ok && ident.Obj == nil && osAliases[ident.Name] {
						name = fun.Sel.Name
					}
				case *ast.Ident:
					if fun.Obj == nil && osAliases["."] {
						name = fun.Name
					}
				}
				if name != "Getenv" && name != "LookupEnv" {
					continue
				}
				if pkg == "store" {
					t.Errorf("%s: inject store configuration instead of calling os.%s", files.Position(call.Pos()), name)
				} else if len(call.Args) == 1 {
					if literal, ok := ast.Unparen(call.Args[0]).(*ast.BasicLit); ok && literal.Kind == token.STRING {
						if key, _ := strconv.Unquote(literal.Value); key == "TELEMETRY_CREDENTIALS_KEY" || key == "WEBHOOK_SECRET_KEY" {
							t.Errorf("%s: inject %s through httpapi.Config", files.Position(call.Pos()), key)
						}
					}
				}
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
}

func TestAppCalendarUsesDefaultLocation(t *testing.T) {
	t.Cleanup(func() { domain.SetDefaultLocation(nil) })
	domain.SetDefaultLocation(nil)
	if got := domain.AppLocation(); got != domain.MoscowLocation {
		t.Fatalf("AppLocation() = %v, want %v", got, domain.MoscowLocation)
	}

	zone := time.FixedZone("test", -11*60*60)
	domain.SetDefaultLocation(zone)
	if got := domain.AppLocation(); got != zone {
		t.Fatalf("AppLocation() = %v, want %v", got, zone)
	}
	before := time.Now().In(zone)
	now := domain.Now()
	today, month := domain.Today(), domain.CurrentMonth()
	after := time.Now().In(zone)
	if now.Location() != zone || now.Before(before) || now.After(after) {
		t.Fatalf("Now() = %v, want current time in %v", now, zone)
	}
	if today != before.Format(time.DateOnly) && today != after.Format(time.DateOnly) {
		t.Errorf("Today() = %s, want the current date in %v", today, zone)
	}
	if month != before.Format("2006-01") && month != after.Format("2006-01") {
		t.Errorf("CurrentMonth() = %s, want the current month in %v", month, zone)
	}
}

// Role rules live in domain and caraccess. A comparison elsewhere silently
// misses a role that is added later, so callers ask a question instead.
func TestRoleComparisonsStayInAccessModules(t *testing.T) {
	t.Parallel()
	files := token.NewFileSet()
	err := filepath.WalkDir("..", func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		slash := filepath.ToSlash(path)
		if entry.IsDir() {
			if slash == "../domain" || slash == "../app/caraccess" {
				return fs.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		file, err := parser.ParseFile(files, path, nil, 0)
		if err != nil {
			return err
		}
		ast.Inspect(file, func(node ast.Node) bool {
			var operands []ast.Expr
			switch n := node.(type) {
			case *ast.BinaryExpr:
				if n.Op == token.EQL || n.Op == token.NEQ {
					operands = []ast.Expr{n.X, n.Y}
				}
			case *ast.CaseClause:
				operands = n.List
			}
			for _, operand := range operands {
				if name := roleConstant(operand); name != "" {
					t.Errorf("%s compares with domain.%s; use a method on CarScope, CarOption or AccessRole",
						files.Position(operand.Pos()), name)
				}
			}
			return true
		})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func roleConstant(expr ast.Expr) string {
	if call, ok := expr.(*ast.CallExpr); ok && len(call.Args) == 1 {
		expr = call.Args[0]
	}
	selector, ok := expr.(*ast.SelectorExpr)
	if !ok {
		return ""
	}
	switch selector.Sel.Name {
	case "RoleOwner", "RoleEditor", "RoleFuelOnly", "RoleViewer":
		return selector.Sel.Name
	}
	return ""
}
