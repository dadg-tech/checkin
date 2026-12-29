package domain_test

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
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
			aliases["store"] = true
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
	const maxCarCoreMethods = 55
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
