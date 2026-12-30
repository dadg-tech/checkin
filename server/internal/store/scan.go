package store

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/georgysavva/scany/v2/sqlscan"
)

type scanner interface {
	Scan(dest ...any) error
}

type sqlQuerier = sqlscan.Querier

func scanOne[T any](ctx context.Context, q sqlQuerier, query string, args ...any) (T, error) {
	var dst T
	err := sqlscan.Get(ctx, q, &dst, query, args...)
	if errors.Is(err, sql.ErrNoRows) {
		return dst, ErrNotFound
	}
	return dst, err
}

func scanAll[T any](ctx context.Context, q sqlQuerier, query string, args ...any) ([]T, error) {
	var dst []T
	if err := sqlscan.Select(ctx, q, &dst, query, args...); err != nil {
		return nil, err
	}
	if dst == nil {
		dst = []T{}
	}
	return dst, nil
}

func scanRows[T any](rows *sql.Rows) ([]T, error) {
	var dst []T
	if err := sqlscan.ScanAll(&dst, rows); err != nil {
		return nil, err
	}
	if dst == nil {
		dst = []T{}
	}
	return dst, nil
}

// jsonColumn implements sql.Scanner for nullable JSON columns stored as text or jsonb.
type jsonColumn[T any] struct {
	Value T
	Valid bool
}

func (c *jsonColumn[T]) Scan(src any) error {
	var zero T
	c.Value = zero
	c.Valid = false
	if src == nil {
		return nil
	}
	var raw []byte
	switch v := src.(type) {
	case []byte:
		raw = v
	case string:
		raw = []byte(v)
	default:
		return fmt.Errorf("store: cannot scan %T into jsonColumn", src)
	}
	if len(raw) == 0 || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return nil
	}
	var value T
	if err := json.Unmarshal(raw, &value); err != nil {
		return fmt.Errorf("store: decode json column: %w", err)
	}
	c.Value = value
	c.Valid = true
	return nil
}
