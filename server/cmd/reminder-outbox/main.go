package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"

	"checkin/server/internal/store"
)

func main() {
	var d store.OutboxDecision
	path := flag.String("db", "", "existing SQLite file (required)")
	flag.StringVar(&d.Action, "action", "list", "list, delivered or retry")
	flag.Int64Var(&d.CarID, "car", 0, "car ID (required for changes)")
	flag.StringVar(&d.Key, "key", "", "exact dedup_key")
	flag.StringVar(&d.Confirm, "confirm", "", "snapshot from list for the verified uncertain attempt")
	flag.Int64Var(&d.MessageID, "message-id", 0, "confirmed Telegram message ID for delivered")
	flag.StringVar(&d.SentAt, "sent-at", "", "actual RFC3339 send time for delivered")
	flag.Parse()
	if *path == "" || flag.NArg() != 0 || d.CarID < 0 {
		flag.Usage()
		os.Exit(2)
	}
	ctx := context.Background()
	var err error
	if d.Action == "list" {
		if d.Key != "" || d.Confirm != "" || d.MessageID != 0 || d.SentAt != "" {
			err = errors.New("list accepts only -db and optional -car")
		} else {
			enc := json.NewEncoder(os.Stdout)
			err = store.InspectReminderOutbox(ctx, *path, d.CarID, func(e store.OutboxEntry) error { return enc.Encode(e) })
		}
	} else {
		err = store.ResolveReminderOutbox(ctx, *path, d)
		if err == nil {
			fmt.Printf("committed action=%s car=%d key=%q\n", d.Action, d.CarID, d.Key)
		}
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
