package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"syscall"

	"checkin/server/internal/attachmentmigration"
	"checkin/server/internal/uploads"
)

func main() {
	var o attachmentmigration.Options
	flag.StringVar(&o.Mode, "mode", "plan", "plan (offline), apply or verify")
	flag.StringVar(&o.DB, "db", "", "read-only SQLite source")
	flag.StringVar(&o.Uploads, "uploads", "", "local uploads root")
	flag.StringVar(&o.Target.Endpoint, "endpoint", "", "S3 HTTPS endpoint")
	flag.StringVar(&o.Target.Bucket, "bucket", "", "private bucket")
	flag.StringVar(&o.Target.Prefix, "prefix", "", "dedicated prefix without trailing slash")
	flag.StringVar(&o.Approve, "approve", "", "reviewed plan SHA256 for apply or verify")
	keysFile := flag.String("keys-file", os.Getenv("UPLOAD_ENCRYPTION_KEYS_FILE"), "encryption keys to validate encrypted sources")
	flag.Parse()
	if flag.NArg() != 0 {
		flag.Usage()
		os.Exit(2)
	}
	ring, err := uploads.LoadKeyRing(os.Getenv("UPLOAD_ENCRYPTION_KEYS"), *keysFile)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	o.KeyRing = ring
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	err = attachmentmigration.Run(ctx, o, os.Stdout)
	stop()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
