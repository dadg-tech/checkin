package main

import (
	"flag"
	"fmt"
	"os"

	"checkin/server/internal/uploadaudit"
	"checkin/server/internal/uploads"
)

func main() {
	dir := flag.String("data-dir", "", "absolute server DATA_DIR")
	mode := flag.String("mode", "report", "report, quarantine or restore")
	approve := flag.String("approve", "", "single action digest from report")
	keysFile := flag.String("keys-file", os.Getenv("UPLOAD_ENCRYPTION_KEYS_FILE"), "read upload encryption keys from this file")
	flag.Parse()
	if flag.NArg() != 0 {
		flag.Usage()
		os.Exit(2)
	}
	ring, err := uploads.LoadKeyRing(os.Getenv("UPLOAD_ENCRYPTION_KEYS"), *keysFile)
	if err == nil {
		err = uploadaudit.Run(*dir, *mode, *approve, ring, os.Stdout)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
