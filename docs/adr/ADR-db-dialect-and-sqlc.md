# ADR: Database Dialect Strategy and `sqlc` Evaluation

- **Status:** Accepted
- **Date:** 2026-12-30
- **Scope:** `server/internal/store`

## Context

`server/internal/store` (~40k LOC across 154 files) supports both **SQLite** (default for single-owner self-hosting) and **PostgreSQL 17** (production multi-user deployment) with parity migrations and tests. Query execution runs through standard `*sql.DB` / `*sql.Tx`, a custom `?` → `$N` placeholder rebinding driver (`pgdriver.go`), and 71 dialect-specific SQL builder branches (`dialect.go`: `sqlJSONAgg`, `sqlJSONObj`, `sqlTimestamp`, `sqlJSONEach*`).

Before this modernization, `store` had 587 positional `.Scan(...)` calls (some spanning 25–30 columns with manual `sql.Null*` variables and `json.Unmarshal` boilerplate). We evaluated two paths:

1. **Incremental `scany/v2` adoption** over existing `*sql.DB` / `*sql.Tx`.
2. **Adopting `sqlc`** for compile-time SQL type-checking and code generation.

## Measured Evidence (Waves 1 & 2)

We migrated six high-boilerplate files to `scany/v2` (`scanOne`, `scanAll`, `sqlscan.NewRowScanner`, and `jsonColumn[T]` in `server/internal/store/scan.go`) while keeping `server/internal/domain` 100% free of database tags:

| Wave | Files | Migrated multi-column `.Scan` calls | Net LOC delta | Notes |
|---|---|---:|---:|---|
| Wave 1 | `error_issues.go`, `expenses.go` (+ callers) | 18+ | +31 (pilot DTOs + `scan.go`) | Eliminated 29-column positional `scanExpenseRow` and repeated `json.Unmarshal` |
| Wave 2 | `trips.go`, `transfer.go`, `calendar_feed.go`, `garage.go` | 25 | +161 (+480 / -319) | Streaming queries use `sqlscan.NewRowScanner`; scalar scans kept as `database/sql` |

Key observations:
- **Safety vs. raw LOC:** Because `server/internal/domain` remains pure (no `db:` tags), unexported `*Row` DTOs + `.toDomain()` methods add slightly more declaration lines than terse positional `Scan(...)` calls, **but** eliminate column-order drift bugs, unify `NULL`/`"null"` JSON decoding via `jsonColumn[T]`, and work identically across SQLite and PostgreSQL 17 with zero driver changes.
- **Why `sqlc` does not fit right now:**
  1. `sqlc` parses static `.sql` files per engine. Our 16 SQL dialect helpers in `dialect.go` (`sqlJSONAgg(pg, ...)`, `sqlJSONObj(pg, ...)`, etc.) and 71 dialect-branching call sites (`IsPostgres` / `DialectPostgres` / `isPG` across `store/`), combined with dynamic `WHERE` clauses and `pgRebindDriver`, cannot be expressed as a single static query set in `sqlc`.
  2. Supporting both SQLite and PostgreSQL 17 in `sqlc` would require duplicating every `.sql` query file across two engines and maintaining a manual adapter interface to unify generated structs—increasing maintenance cost rather than reducing it.

## Decision

1. **Keep dual SQLite + PostgreSQL 17 support** with `pgRebindDriver` and `dialect.go`.
2. **Standardize on `scany/v2` (`server/internal/store/scan.go`) for wide/structured queries** (roughly `>= 6` columns or any query decoding JSON columns), using unexported `*Row` DTOs + `.toDomain()` so `server/internal/domain` stays pure.
3. **Keep plain `database/sql` `.Scan(...)`** for narrow/scalar queries (`COUNT(*)`, `EXISTS(...)`, 1–4 column lookups) where a `*Row` struct adds noise without safety value.
4. **Use `sqlscan.NewRowScanner(rows)`** for any loop that stops early on a `limit` or streaming filter (never materialize full history with `scanAll` before slicing).
5. **Defer `sqlc`** until either (a) SQLite support is retired in favor of PostgreSQL-only deployment, or (b) a new isolated PostgreSQL-only bounded context is introduced.

## Consequences

- **Positive:** Zero disruption to single-binary SQLite self-hosting; zero `domain` coupling; incremental file-by-file adoption; safer wide-row and JSON column decoding.
- **Negative:** SQL syntax/column typos are still caught by unit and PostgreSQL 17 CI parity tests (`CHECKIN_TEST_POSTGRES_URL`) rather than at compile time.
