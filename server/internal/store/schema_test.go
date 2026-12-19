package store_test

import (
	"go/scanner"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

func TestSchemaChangesUseGoose(t *testing.T) {
	t.Parallel()
	ddl := regexp.MustCompile(`(?i)\b(?:create|alter|drop)\s+(?:(?:unique|virtual)\s+)?(?:table|index|trigger|view)\b`)
	err := filepath.WalkDir("../..", func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return err
		}
		src, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		file := token.NewFileSet().AddFile(path, -1, len(src))
		var s scanner.Scanner
		s.Init(file, src, nil, 0)
		for {
			pos, kind, literal := s.Scan()
			if kind == token.EOF {
				return nil
			}
			if kind == token.STRING {
				sql, _ := strconv.Unquote(literal)
				if ddl.MatchString(sql) {
					t.Errorf("%s: move schema changes into a Goose migration in server/internal/store/migrations", file.Position(pos))
				}
			}
		}
	})
	if err != nil {
		t.Fatal(err)
	}
}
