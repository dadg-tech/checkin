package receipts

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/documenttool"
)

func newFakeTesseract(t *testing.T, script string) *Tesseract {
	t.Helper()
	bin := filepath.Join(t.TempDir(), "tesseract")
	if err := os.WriteFile(bin, []byte("#!/bin/sh\n"+script+"\n"), 0755); err != nil {
		t.Fatalf("write fake tesseract: %v", err)
	}
	return &Tesseract{
		binary:  bin,
		langs:   tesseractLanguages,
		psm:     tesseractPSM,
		timeout: defaultRecognizeTimeout,
		gate:    documenttool.NewQueue(defaultMaxConcurrency, 1, defaultRecognizeTimeout),
		now:     func() time.Time { return time.Date(2026, 6, 15, 12, 0, 0, 0, time.UTC) },
	}
}

func installFakeTesseract(t *testing.T, script string) string {
	t.Helper()
	dir := t.TempDir()
	bin := filepath.Join(dir, "tesseract")
	if err := os.WriteFile(bin, []byte("#!/bin/sh\n"+script+"\n"), 0755); err != nil {
		t.Fatalf("write fake tesseract: %v", err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+"/bin"+string(os.PathListSeparator)+"/usr/bin")
	return dir
}

func TestNewTesseractChecksBinaryAndLanguages(t *testing.T) {
	t.Run("missing binary in PATH", func(t *testing.T) {
		t.Setenv("PATH", t.TempDir())
		_, err := NewTesseract(context.Background())
		if err == nil || !strings.Contains(err.Error(), "not found") {
			t.Fatalf("NewTesseract() error = %v, want missing binary error", err)
		}
	})

	t.Run("missing rus traineddata", func(t *testing.T) {
		installFakeTesseract(t, `
if [ "$1" = "--list-langs" ]; then
  echo 'List of available languages in "/share/tessdata/" (2):'
  echo 'eng'
  echo 'osd'
  exit 0
fi
exit 1`)
		_, err := NewTesseract(context.Background())
		if err == nil || !strings.Contains(err.Error(), "rus") {
			t.Fatalf("NewTesseract() error = %v, want missing rus error", err)
		}
	})

	t.Run("missing eng traineddata", func(t *testing.T) {
		installFakeTesseract(t, `
if [ "$1" = "--list-langs" ]; then
  echo 'List of available languages in "/share/tessdata/" (1):'
  echo 'rus'
  exit 0
fi
exit 1`)
		_, err := NewTesseract(context.Background())
		if err == nil || !strings.Contains(err.Error(), "eng") {
			t.Fatalf("NewTesseract() error = %v, want missing eng error", err)
		}
	})

	t.Run("succeeds with rus and eng", func(t *testing.T) {
		installFakeTesseract(t, `
if [ "$1" = "--list-langs" ]; then
  echo 'List of available languages in "/share/tessdata/" (3):'
  echo 'eng'
  echo 'osd'
  echo 'rus'
  exit 0
fi
exit 1`)
		r, err := NewTesseract(context.Background())
		if err != nil {
			t.Fatalf("NewTesseract() unexpected error: %v", err)
		}
		var _ Recognizer = r
	})
}

func TestTesseractDashboardLayout(t *testing.T) {
	t.Parallel()
	r := newFakeTesseract(t, `cat >/dev/null; printf '%s' "$6"`)
	image := makeTestPNG(t, 64, 32)
	if got, err := r.RecognizeDashboardText(t.Context(), image); err != nil || got != "11" {
		t.Fatalf("dashboard page mode = %q, %v", got, err)
	}
	if got, err := r.RecognizeText(t.Context(), image); err != nil || got != "6" {
		t.Fatalf("receipt page mode after dashboard = %q, %v", got, err)
	}
}

func TestTesseractRecognizeCLIArgsStdinAndDraftJSON(t *testing.T) {
	t.Parallel()
	argsFile := filepath.Join(t.TempDir(), "args.txt")
	stdinFile := filepath.Join(t.TempDir(), "stdin.bin")
	envFile := filepath.Join(t.TempDir(), "omp.txt")

	r := newFakeTesseract(t, `
printf '%s\n' "$@" > "`+argsFile+`"
printf '%s' "$OMP_THREAD_LIMIT" > "`+envFile+`"
cat > "`+stdinFile+`"
printf 'АЗС ЛУКОЙЛ\n18.04.2026 12:30\nИТОГО К ОПЛАТЕ: 3 450,50 ₽\n'
`)

	img := makeTestPNG(t, 64, 32)
	draft, err := r.Recognize(context.Background(), img)
	if err != nil {
		t.Fatalf("Recognize: %v", err)
	}
	assertDraftEqual(t, draft, kopecksPtr(345050), strPtr("2026-04-18"))

	gotArgsBytes, err := os.ReadFile(argsFile)
	if err != nil {
		t.Fatalf("read args: %v", err)
	}
	gotArgs := strings.Fields(string(gotArgsBytes))
	wantArgs := []string{"stdin", "stdout", "-l", "rus+eng", "--psm", "6"}
	if strings.Join(gotArgs, "|") != strings.Join(wantArgs, "|") {
		t.Fatalf("tesseract args = %v, want %v", gotArgs, wantArgs)
	}

	gotEnv, err := os.ReadFile(envFile)
	if err != nil {
		t.Fatalf("read omp env: %v", err)
	}
	if string(gotEnv) != "1" {
		t.Fatalf("OMP_THREAD_LIMIT = %q, want 1", string(gotEnv))
	}

	gotStdin, err := os.ReadFile(stdinFile)
	if err != nil {
		t.Fatalf("read stdin: %v", err)
	}
	if !bytes.Equal(gotStdin, img) {
		t.Fatalf("stdin bytes mismatch: got %d bytes, want %d", len(gotStdin), len(img))
	}

	rawJSON, err := json.Marshal(draft)
	if err != nil {
		t.Fatalf("marshal draft: %v", err)
	}
	const wantJSON = `{"amountKopecks":345050,"date":"2026-04-18"}`
	if string(rawJSON) != wantJSON {
		t.Fatalf("draft JSON = %s, want %s", rawJSON, wantJSON)
	}

	// Verify nil fields serialize as explicit JSON null.
	nilJSON, err := json.Marshal(Draft{})
	if err != nil {
		t.Fatalf("marshal empty draft: %v", err)
	}
	if string(nilJSON) != `{"amountKopecks":null,"date":null}` {
		t.Fatalf("empty draft JSON = %s, want null fields", nilJSON)
	}
}

func TestTesseractRecognizeBoundedConcurrencyAndBusy(t *testing.T) {
	t.Parallel()
	startedFile := filepath.Join(t.TempDir(), "started")
	releaseFile := filepath.Join(t.TempDir(), "release")

	r := newFakeTesseract(t, `
cat >/dev/null
touch "`+startedFile+`"
while [ ! -f "`+releaseFile+`" ]; do
  sleep 0.02
done
printf 'Дата: 2026-05-01\nИТОГО: 1000.00\n'
`)
	entered := make(chan struct{})
	r.gate.OnWaiting = func() { close(entered) }

	img := makeTestPNG(t, 32, 32)
	done := make(chan error, 1)
	go func() {
		_, recErr := r.Recognize(context.Background(), img)
		done <- recErr
	}()

	// Wait until the first worker holds the slot.
	deadline := time.Now().Add(3 * time.Second)
	for {
		if _, err := os.Stat(startedFile); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("timed out waiting for first OCR call to start")
		}
		time.Sleep(10 * time.Millisecond)
	}

	// Invalid image still fails before taking a queue place.
	_, err := r.Recognize(context.Background(), []byte("not an image"))
	if !errors.Is(err, ErrInvalidImage) {
		t.Fatalf("invalid image while busy error = %v, want ErrInvalidImage", err)
	}

	queued := make(chan Draft, 1)
	queuedErr := make(chan error, 1)
	go func() {
		draft, recErr := r.Recognize(context.Background(), img)
		if recErr != nil {
			queuedErr <- recErr
			return
		}
		queued <- draft
	}()
	select {
	case <-entered:
	case <-time.After(3 * time.Second):
		t.Fatal("second OCR call did not wait for the slot")
	}
	_, err = r.Recognize(context.Background(), img)
	if !errors.Is(err, ErrBusy) {
		t.Fatalf("third Recognize() error = %v, want ErrBusy", err)
	}

	// Release first call. The queued call must then run, not stay busy.
	if err := os.WriteFile(releaseFile, []byte("go"), 0600); err != nil {
		t.Fatalf("write release file: %v", err)
	}
	if err := <-done; err != nil {
		t.Fatalf("first Recognize() failed: %v", err)
	}
	select {
	case err := <-queuedErr:
		t.Fatalf("queued Recognize() error = %v", err)
	case draft := <-queued:
		assertDraftEqual(t, draft, kopecksPtr(100000), strPtr("2026-05-01"))
	case <-time.After(3 * time.Second):
		t.Fatal("queued Recognize() did not finish")
	}

	draft, err := r.Recognize(context.Background(), img)
	if err != nil {
		t.Fatalf("Recognize() after slot release failed: %v", err)
	}
	assertDraftEqual(t, draft, kopecksPtr(100000), strPtr("2026-05-01"))
}

func TestTesseractRecognizeBusyWhenSlotWaitExpires(t *testing.T) {
	t.Parallel()
	startedFile := filepath.Join(t.TempDir(), "started")
	releaseFile := filepath.Join(t.TempDir(), "release")
	r := newFakeTesseract(t, `
cat >/dev/null
touch "`+startedFile+`"
while [ ! -f "`+releaseFile+`" ]; do
  sleep 0.02
done
printf 'Дата: 2026-05-01\nИТОГО: 1000.00\n'
`)
	r.gate = documenttool.NewQueue(1, 1, 30*time.Millisecond)
	img := makeTestPNG(t, 32, 32)
	done := make(chan error, 1)
	go func() {
		_, recErr := r.Recognize(context.Background(), img)
		done <- recErr
	}()
	deadline := time.Now().Add(3 * time.Second)
	for {
		if _, err := os.Stat(startedFile); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("timed out waiting for first OCR call to start")
		}
		time.Sleep(10 * time.Millisecond)
	}
	ctx, cancel := context.WithCancel(context.Background())
	r.gate.OnWaiting = func() { cancel() }
	if _, err := r.Recognize(ctx, img); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled wait error = %v, want context.Canceled", err)
	}
	r.gate.OnWaiting = nil
	started := time.Now()
	if _, err := r.Recognize(context.Background(), img); !errors.Is(err, ErrBusy) {
		t.Fatalf("expired wait error = %v, want ErrBusy", err)
	}
	if time.Since(started) > time.Second {
		t.Fatalf("slot wait lasted %s", time.Since(started))
	}
	if err := os.WriteFile(releaseFile, []byte("go"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := <-done; err != nil {
		t.Fatalf("first Recognize() failed: %v", err)
	}
}

func TestTesseractRecognizeRespectsDeadlineAndMapsDecodeError(t *testing.T) {
	t.Parallel()
	t.Run("enforces deadline", func(t *testing.T) {
		t.Parallel()
		r := newFakeTesseract(t, `
cat >/dev/null
exec sleep 5
`)
		r.timeout = 50 * time.Millisecond

		_, err := r.Recognize(context.Background(), makeTestPNG(t, 32, 32))
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("Recognize() error = %v, want context.DeadlineExceeded", err)
		}
	})

	t.Run("maps Leptonica decode error to ErrInvalidImage", func(t *testing.T) {
		t.Parallel()
		r := newFakeTesseract(t, `
cat >/dev/null
echo 'libpng error: IDAT: CRC error' >&2
echo 'Error in pixReadMemPng: internal png error' >&2
exit 1
`)
		_, err := r.Recognize(context.Background(), makeTestPNG(t, 32, 32))
		if !errors.Is(err, ErrInvalidImage) {
			t.Fatalf("Recognize() error = %v, want ErrInvalidImage", err)
		}
	})

	t.Run("rejects oversize OCR stdout", func(t *testing.T) {
		t.Parallel()
		r := newFakeTesseract(t, `
cat >/dev/null
head -c 600000 /dev/zero | tr '\0' 'A'
`)
		_, err := r.Recognize(context.Background(), makeTestPNG(t, 32, 32))
		if err == nil || !strings.Contains(err.Error(), "exceeded limit") {
			t.Fatalf("Recognize() error = %v, want output limit error", err)
		}
	})
}

func TestRealTesseractEndToEnd(t *testing.T) {
	t.Parallel()
	scanner, err := NewTesseract(t.Context())
	if err != nil {
		t.Skipf("Tesseract with rus and eng is required: %v", err)
	}

	photo, err := os.ReadFile("testdata/receipt.png")
	if err != nil {
		t.Fatal(err)
	}
	draft, err := scanner.Recognize(t.Context(), photo)
	if err != nil {
		t.Fatal(err)
	}
	assertDraftEqual(t, draft, kopecksPtr(320050), strPtr("2025-04-18"))
}
