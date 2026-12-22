package store

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/stdlib"
)

const postgresDriverName = "checkin-pgx"

func init() {
	sql.Register(postgresDriverName, pgRebindDriver{base: stdlib.GetDefaultDriver()})
}

// RebindPostgres translates SQLite-style ? and ?N positional placeholders into
// PostgreSQL $N placeholders while preserving string literals, quoted
// identifiers, dollar-quoted blocks, and SQL comments. Queries that already
// contain PostgreSQL $N placeholders are returned unchanged.
func RebindPostgres(query string) string {
	if !strings.ContainsRune(query, '?') {
		return query
	}
	var out strings.Builder
	out.Grow(len(query) + 16)
	nextParam := 1
	n := len(query)
	i := 0
	for i < n {
		ch := query[i]
		switch {
		case ch == '\'':
			out.WriteByte(ch)
			i++
			for i < n {
				c := query[i]
				out.WriteByte(c)
				i++
				if c == '\'' {
					if i < n && query[i] == '\'' {
						out.WriteByte(query[i])
						i++
						continue
					}
					break
				}
			}
		case ch == '"':
			out.WriteByte(ch)
			i++
			for i < n {
				c := query[i]
				out.WriteByte(c)
				i++
				if c == '"' {
					if i < n && query[i] == '"' {
						out.WriteByte(query[i])
						i++
						continue
					}
					break
				}
			}
		case ch == '-' && i+1 < n && query[i+1] == '-':
			out.WriteString("--")
			i += 2
			for i < n {
				c := query[i]
				out.WriteByte(c)
				i++
				if c == '\n' {
					break
				}
			}
		case ch == '/' && i+1 < n && query[i+1] == '*':
			out.WriteString("/*")
			i += 2
			depth := 1
			for i < n && depth > 0 {
				if query[i] == '/' && i+1 < n && query[i+1] == '*' {
					out.WriteString("/*")
					i += 2
					depth++
					continue
				}
				if query[i] == '*' && i+1 < n && query[i+1] == '/' {
					out.WriteString("*/")
					i += 2
					depth--
					continue
				}
				out.WriteByte(query[i])
				i++
			}
		case ch == '$':
			// Check for $N positional placeholder (already Postgres-bound)
			if i+1 < n && query[i+1] >= '1' && query[i+1] <= '9' {
				return query
			}
			// Check for dollar-quoted literal $tag$...$tag$
			if tagEnd := dollarQuoteEnd(query, i); tagEnd > 0 {
				tag := query[i:tagEnd]
				out.WriteString(tag)
				i = tagEnd
				if closeIdx := strings.Index(query[i:], tag); closeIdx >= 0 {
					out.WriteString(query[i : i+closeIdx+len(tag)])
					i += closeIdx + len(tag)
				} else {
					out.WriteString(query[i:])
					return out.String()
				}
				continue
			}
			out.WriteByte(ch)
			i++
		case ch == '?':
			j := i + 1
			for j < n && query[j] >= '0' && query[j] <= '9' {
				j++
			}
			if j > i+1 {
				num, err := strconv.Atoi(query[i+1 : j])
				if err == nil && num > 0 {
					out.WriteByte('$')
					out.WriteString(strconv.Itoa(num))
					if num >= nextParam {
						nextParam = num + 1
					}
					i = j
					continue
				}
			}
			out.WriteByte('$')
			out.WriteString(strconv.Itoa(nextParam))
			nextParam++
			i++
		default:
			out.WriteByte(ch)
			i++
		}
	}
	return out.String()
}

func dollarQuoteEnd(s string, start int) int {
	if start >= len(s) || s[start] != '$' {
		return -1
	}
	if start+1 < len(s) && s[start+1] == '$' {
		return start + 2
	}
	i := start + 1
	if i >= len(s) || !(s[i] == '_' || (s[i] >= 'a' && s[i] <= 'z') || (s[i] >= 'A' && s[i] <= 'Z')) {
		return -1
	}
	i++
	for i < len(s) && (s[i] == '_' || (s[i] >= 'a' && s[i] <= 'z') || (s[i] >= 'A' && s[i] <= 'Z') || (s[i] >= '0' && s[i] <= '9')) {
		i++
	}
	if i < len(s) && s[i] == '$' {
		return i + 1
	}
	return -1
}

type pgRebindDriver struct {
	base driver.Driver
}

func (d pgRebindDriver) Open(name string) (driver.Conn, error) {
	conn, err := d.base.Open(name)
	if err != nil {
		return nil, err
	}
	return &pgRebindConn{conn: conn}, nil
}

func (d pgRebindDriver) OpenConnector(name string) (driver.Connector, error) {
	if dc, ok := d.base.(driver.DriverContext); ok {
		connector, err := dc.OpenConnector(name)
		if err != nil {
			return nil, err
		}
		return &pgRebindConnector{connector: connector, drv: d}, nil
	}
	return &pgRebindConnector{name: name, drv: d}, nil
}

type pgRebindConnector struct {
	connector driver.Connector
	name      string
	drv       pgRebindDriver
}

func (c *pgRebindConnector) Connect(ctx context.Context) (driver.Conn, error) {
	if c.connector != nil {
		conn, err := c.connector.Connect(ctx)
		if err != nil {
			return nil, err
		}
		return &pgRebindConn{conn: conn}, nil
	}
	return c.drv.Open(c.name)
}

func (c *pgRebindConnector) Driver() driver.Driver {
	return c.drv
}

type pgRebindConn struct {
	conn driver.Conn
}

func (c *pgRebindConn) Prepare(query string) (driver.Stmt, error) {
	return c.conn.Prepare(RebindPostgres(query))
}

func (c *pgRebindConn) PrepareContext(ctx context.Context, query string) (driver.Stmt, error) {
	q := RebindPostgres(query)
	if pc, ok := c.conn.(driver.ConnPrepareContext); ok {
		return pc.PrepareContext(ctx, q)
	}
	return c.conn.Prepare(q)
}

func (c *pgRebindConn) ExecContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Result, error) {
	q := RebindPostgres(query)
	if ec, ok := c.conn.(driver.ExecerContext); ok {
		return ec.ExecContext(ctx, q, args)
	}
	return nil, driver.ErrSkip
}

func (c *pgRebindConn) QueryContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Rows, error) {
	q := RebindPostgres(query)
	if qc, ok := c.conn.(driver.QueryerContext); ok {
		return qc.QueryContext(ctx, q, args)
	}
	return nil, driver.ErrSkip
}

func (c *pgRebindConn) Begin() (driver.Tx, error) {
	return c.conn.Begin()
}

func (c *pgRebindConn) BeginTx(ctx context.Context, opts driver.TxOptions) (driver.Tx, error) {
	if bt, ok := c.conn.(driver.ConnBeginTx); ok {
		return bt.BeginTx(ctx, opts)
	}
	return c.conn.Begin()
}

func (c *pgRebindConn) Ping(ctx context.Context) error {
	if p, ok := c.conn.(driver.Pinger); ok {
		return p.Ping(ctx)
	}
	return nil
}

func (c *pgRebindConn) ResetSession(ctx context.Context) error {
	if rs, ok := c.conn.(driver.SessionResetter); ok {
		return rs.ResetSession(ctx)
	}
	return nil
}

func (c *pgRebindConn) IsValid() bool {
	if v, ok := c.conn.(driver.Validator); ok {
		return v.IsValid()
	}
	return true
}

func (c *pgRebindConn) CheckNamedValue(nv *driver.NamedValue) error {
	if cnv, ok := c.conn.(driver.NamedValueChecker); ok {
		return cnv.CheckNamedValue(nv)
	}
	return driver.ErrSkip
}

func (c *pgRebindConn) Close() error {
	return c.conn.Close()
}

// IsConstraintError reports whether err is a SQLite or PostgreSQL integrity
// constraint violation (UNIQUE, FOREIGN KEY, CHECK, NOT NULL, EXCLUSION).
func IsConstraintError(err error) bool {
	if err == nil {
		return false
	}
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		return strings.HasPrefix(pgErr.Code, "23")
	}
	return strings.Contains(strings.ToLower(err.Error()), "constraint")
}
