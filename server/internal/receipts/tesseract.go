package receipts

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os/exec"
	"strings"
	"time"

	"checkin/server/internal/documenttool"
)

const (
	tesseractBinaryName     = "tesseract"
	tesseractLanguages      = "rus+eng"
	tesseractPSM            = "6"
	defaultMaxConcurrency   = 1
	defaultRecognizeTimeout = 12 * time.Second
	startupCheckTimeout     = 5 * time.Second
	maxOCROutputBytes       = 512 << 10
	maxStderrBytes          = 16 << 10
)

// Tesseract runs the local tesseract CLI via stdin/stdout to extract receipt fields.
type Tesseract struct {
	binary  string
	langs   string
	psm     string
	timeout time.Duration
	gate    *documenttool.Queue
	now     func() time.Time
}

var _ Recognizer = (*Tesseract)(nil)

// NewTesseract verifies that the tesseract binary is in PATH and that both
// Russian (rus) and English (eng) traineddata packs are installed.
func NewTesseract(ctx context.Context) (*Tesseract, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}

	binaryPath, err := exec.LookPath(tesseractBinaryName)
	if err != nil {
		return nil, fmt.Errorf("tesseract binary not found in PATH: %w", err)
	}

	checkCtx, cancel := context.WithTimeout(ctx, startupCheckTimeout)
	defer cancel()

	cmd := documenttool.Command(checkCtx, binaryPath, "--list-langs")
	out, err := cmd.CombinedOutput()
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if checkCtx.Err() != nil {
			return nil, fmt.Errorf("tesseract --list-langs timed out: %w", checkCtx.Err())
		}
		return nil, fmt.Errorf("tesseract --list-langs failed: %w: %s", err, compactDiagnostic(string(out)))
	}

	available := parseListedLanguages(string(out))
	var missing []string
	for _, req := range []string{"rus", "eng"} {
		if !available[req] {
			missing = append(missing, req)
		}
	}
	if len(missing) > 0 {
		return nil, fmt.Errorf("tesseract missing required trained languages: %s", strings.Join(missing, ", "))
	}

	return &Tesseract{
		binary:  binaryPath,
		langs:   tesseractLanguages,
		psm:     tesseractPSM,
		timeout: defaultRecognizeTimeout,
		gate:    documenttool.NewQueue(defaultMaxConcurrency, 1, defaultRecognizeTimeout),
		now:     time.Now,
	}, nil
}

// Recognize validates imageBytes, runs local Tesseract OCR with bounded
// concurrency and deadline, and returns confidently extracted draft fields.
func (t *Tesseract) Recognize(ctx context.Context, imageBytes []byte) (Draft, error) {
	text, err := t.RecognizeText(ctx, imageBytes)
	if err != nil {
		return Draft{}, err
	}
	nowFn := t.now
	if nowFn == nil {
		nowFn = time.Now
	}
	return ExtractText(text, nowFn()), nil
}

// Instrument displays have scattered labels and readouts. Share receipt OCR's
// process limit, timeout and validation without changing its page layout.
func (t *Tesseract) RecognizeDashboardText(ctx context.Context, imageBytes []byte) (string, error) {
	panel := *t
	panel.psm = "11"
	return panel.RecognizeText(ctx, imageBytes)
}

func (t *Tesseract) RecognizeText(ctx context.Context, imageBytes []byte) (string, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if err := validateImage(imageBytes); err != nil {
		return "", err
	}

	release, err := t.gate.Acquire(ctx, ErrBusy)
	if err != nil {
		return "", err
	}
	defer release()

	ocrCtx, cancel := context.WithTimeout(ctx, t.timeout)
	defer cancel()

	releaseTool, err := documenttool.Acquire(ocrCtx, ErrBusy)
	if err != nil {
		return "", err
	}
	defer releaseTool()
	text, err := t.runCLI(ocrCtx, imageBytes)
	if err != nil {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		if ocrCtx.Err() != nil {
			return "", ocrCtx.Err()
		}
		return "", err
	}
	return text, nil
}

func (t *Tesseract) runCLI(ctx context.Context, imageBytes []byte) (string, error) {
	cmd := documenttool.Command(ctx, t.binary, "stdin", "stdout", "-l", t.langs, "--psm", t.psm)
	cmd.Stdin = bytes.NewReader(imageBytes)

	stdout := &limitedBuffer{limit: maxOCROutputBytes}
	stderr := &limitedBuffer{limit: maxStderrBytes}
	cmd.Stdout = stdout
	cmd.Stderr = stderr

	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		errMsg := compactDiagnostic(stderr.String())
		if isImageReadFailure(errMsg) {
			return "", fmt.Errorf("%w: %s", ErrInvalidImage, errMsg)
		}
		if errMsg != "" {
			return "", fmt.Errorf("tesseract ocr failed: %w: %s", err, errMsg)
		}
		return "", fmt.Errorf("tesseract ocr failed: %w", err)
	}
	if stdout.truncated {
		return "", errors.New("tesseract ocr output exceeded limit")
	}
	return stdout.String(), nil
}

func parseListedLanguages(output string) map[string]bool {
	langs := make(map[string]bool)
	for _, rawLine := range strings.Split(output, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.ContainsAny(line, " \t:") {
			continue
		}
		langs[line] = true
	}
	return langs
}

func isImageReadFailure(stderr string) bool {
	lower := strings.ToLower(stderr)
	for _, marker := range []string{
		"pixreadmem",
		"pixread",
		"libpng",
		"libjpeg",
		"not a jpeg",
		"premature end",
		"webp",
		"cannot be read",
		"unsupported image",
		"corrupt",
	} {
		if strings.Contains(lower, marker) {
			return true
		}
	}
	return false
}

func compactDiagnostic(s string) string {
	fields := strings.Fields(s)
	out := strings.Join(fields, " ")
	const maxDiagLen = 240
	if len(out) > maxDiagLen {
		return out[:maxDiagLen]
	}
	return out
}

type limitedBuffer struct {
	buf       bytes.Buffer
	limit     int
	truncated bool
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	if b.buf.Len() < b.limit {
		remaining := b.limit - b.buf.Len()
		if len(p) > remaining {
			b.buf.Write(p[:remaining])
			b.truncated = true
		} else {
			b.buf.Write(p)
		}
	} else if len(p) > 0 {
		b.truncated = true
	}
	return len(p), nil
}

func (b *limitedBuffer) String() string {
	return b.buf.String()
}
