package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"strings"

	"checkin/server/internal/store"
)

func runMigrateDB(ctx context.Context, args []string, output io.Writer) error {
	flags := flag.NewFlagSet("migrate-db", flag.ContinueOnError)
	from := flags.String("from", "", "source SQLite file path or PostgreSQL URL")
	to := flags.String("to", "", "destination PostgreSQL URL or SQLite file path")
	force := flags.Bool("force", false, "truncate destination tables before copying")
	verifyOnly := flags.Bool("verify-only", false, "compare row counts and expense totals without writing")
	if err := flags.Parse(args); err != nil {
		return err
	}
	srcTarget := strings.TrimSpace(*from)
	dstTarget := strings.TrimSpace(*to)
	if srcTarget == "" || dstTarget == "" || flags.NArg() != 0 {
		return errors.New("usage: checkin migrate-db --from <sqlite-path|postgres-url> --to <postgres-url|sqlite-path> [--force] [--verify-only]")
	}
	if srcTarget == dstTarget {
		return errors.New("--from and --to must point to different databases")
	}

	src, err := store.OpenBackupSource(ctx, srcTarget)
	if err != nil {
		return fmt.Errorf("open source database: %w", err)
	}
	defer src.Close()

	var dst *store.Store
	if *verifyOnly {
		dst, err = store.OpenBackupSource(ctx, dstTarget)
	} else {
		dst, err = store.Open(ctx, dstTarget)
	}
	if err != nil {
		return fmt.Errorf("open destination database: %w", err)
	}
	defer dst.Close()

	report, err := store.TransferDatabase(ctx, src, dst, store.TransferOptions{
		TruncateDestination: *force,
		VerifyOnly:          *verifyOnly,
	})
	if err != nil {
		return err
	}
	return json.NewEncoder(output).Encode(struct {
		VerifiedOnly        bool             `json:"verifiedOnly"`
		SourceDialect       store.Dialect    `json:"sourceDialect"`
		DestinationDialect  store.Dialect    `json:"destinationDialect"`
		TablesCopied        int              `json:"tablesCopied"`
		RowsCopied          int64            `json:"rowsCopied"`
		ExpensesTotalKopeck int64            `json:"expensesTotalKopecks"`
		TableCounts         map[string]int64 `json:"tableCounts,omitempty"`
	}{
		VerifiedOnly:        *verifyOnly,
		SourceDialect:       src.Dialect(),
		DestinationDialect:  dst.Dialect(),
		TablesCopied:        report.TablesCopied,
		RowsCopied:          report.RowsCopied,
		ExpensesTotalKopeck: report.ExpensesTotalKopeck,
		TableCounts:         report.TableCounts,
	})
}
