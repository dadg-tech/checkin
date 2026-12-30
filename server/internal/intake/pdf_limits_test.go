package intake

import (
	"bytes"
	"compress/zlib"
	"context"
	"errors"
	"fmt"
	"image/png"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type pdfOCRFunc func(context.Context, []byte) (string, error)

func (f pdfOCRFunc) RecognizeText(ctx context.Context, data []byte) (string, error) {
	return f(ctx, data)
}

func TestPDFTextSharesCapacityWithScannedDocumentOCR(t *testing.T) {
	bin := t.TempDir()
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	for name, script := range map[string]string{
		"pdftotext": "#!/bin/sh\nexit 1\n",
		"pdftoppm":  "#!/bin/sh\n[ \"$2\" = 1 ] && printf page-one\n",
	} {
		if err := os.WriteFile(filepath.Join(bin, name), []byte(script), 0700); err != nil {
			t.Fatal(err)
		}
	}
	scanned := []byte("%PDF-1.4\n")
	started := make(chan struct{})
	finish := make(chan struct{})
	engine := NewEngine(pdfOCRFunc(func(ctx context.Context, data []byte) (string, error) {
		if string(data) != "page-one" {
			return "", errors.New("unexpected page")
		}
		close(started)
		select {
		case <-finish:
			return "Tire rotation", nil
		case <-ctx.Done():
			return "", ctx.Err()
		}
	}), nil, nil)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	result := make(chan error, 1)
	go func() {
		_, err := engine.DocumentText(ctx, scanned, "application/pdf")
		result <- err
	}()
	select {
	case <-started:
	case err := <-result:
		t.Fatalf("document did not reach OCR: %v", err)
	}
	printed := []byte("%PDF-1.4\nstream\nBT (Service) Tj ET\nendstream")
	entered := make(chan struct{})
	pdfQueue.OnWaiting = func() {
		select {
		case <-entered:
		default:
			close(entered)
		}
	}
	t.Cleanup(func() { pdfQueue.OnWaiting = nil })
	queued := make(chan error, 1)
	go func() {
		_, err := PDFText(t.Context(), printed)
		queued <- err
	}()
	select {
	case <-entered:
	case err := <-queued:
		t.Fatalf("queued PDF returned before waiting: %v", err)
	case <-time.After(2 * time.Second):
		t.Fatal("PDF did not wait for the slot")
	}
	if _, err := PDFText(t.Context(), printed); !errors.Is(err, ErrPDFBusy) {
		t.Fatalf("PDF text while a document is queued: %v, want ErrPDFBusy", err)
	}
	close(finish)
	if err := <-result; err != nil {
		t.Fatalf("scanned PDF: %v", err)
	}
	if err := <-queued; err != nil {
		t.Fatalf("queued PDF text: %v", err)
	}
	cancel()
	if text, err := PDFText(t.Context(), printed); err != nil || !strings.Contains(text, "Service") {
		t.Fatalf("PDF text after the queue drained = %q, %v", text, err)
	}
}

func TestPDFTextBoundsDecodedStreams(t *testing.T) {
	t.Setenv("PATH", t.TempDir())
	var stream bytes.Buffer
	writer := zlib.NewWriter(&stream)
	if _, err := writer.Write(bytes.Repeat([]byte(" "), (2<<20)+1)); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	data := append([]byte("%PDF-1.4\n<< /Filter /FlateDecode >>\nstream\n"), stream.Bytes()...)
	data = append(data, []byte("\nendstream")...)
	if text, err := PDFText(t.Context(), data); err == nil || text != "" {
		t.Fatalf("excess decoded PDF data = %q, %v", text, err)
	}
}

func TestRealPopplerReadsAndRendersPDF(t *testing.T) {
	t.Parallel()
	for _, tool := range []string{"pdftotext", "pdftoppm"} {
		if _, err := exec.LookPath(tool); err != nil {
			t.Skipf("%s required to check the native PDF pipeline", tool)
		}
	}
	stream := "BT /F1 90 Tf 100 1000 Td (Tire rotation) Tj ET\n"
	objects := []string{
		"<< /Type /Catalog /Pages 2 0 R >>",
		"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
		"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8000 4000] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
		"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
		fmt.Sprintf("<< /Length %d >>\nstream\n%sendstream", len(stream), stream),
	}
	var pdf bytes.Buffer
	pdf.WriteString("%PDF-1.4\n")
	offsets := make([]int, 0, len(objects))
	for i, object := range objects {
		offsets = append(offsets, pdf.Len())
		fmt.Fprintf(&pdf, "%d 0 obj\n%s\nendobj\n", i+1, object)
	}
	xref := pdf.Len()
	fmt.Fprintf(&pdf, "xref\n0 %d\n0000000000 65535 f \n", len(objects)+1)
	for _, offset := range offsets {
		fmt.Fprintf(&pdf, "%010d 00000 n \n", offset)
	}
	fmt.Fprintf(&pdf, "trailer\n<< /Root 1 0 R /Size %d >>\nstartxref\n%d\n%%%%EOF\n", len(objects)+1, xref)

	text, err := PDFText(t.Context(), pdf.Bytes())
	if err != nil || !strings.Contains(text, "Tire rotation") {
		t.Fatalf("PDF text = %q, %v", text, err)
	}
	binary, err := exec.LookPath("pdftoppm")
	if err != nil {
		t.Fatal(err)
	}
	page, err := renderPDFPage(t.Context(), binary, pdf.Bytes(), 1)
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(page))
	if err != nil || cfg.Width != 2200 || cfg.Height != 1100 {
		t.Fatalf("raster = %dx%d, %v", cfg.Width, cfg.Height, err)
	}
}

func TestDocumentTextReportsScannedPages(t *testing.T) {
	for _, count := range []int{1, 5} {
		t.Run(fmt.Sprint(count), func(t *testing.T) {
			bin := t.TempDir()
			t.Setenv("PATH", bin)
			for tool, script := range map[string]string{
				"pdftotext": "#!/bin/sh\nexit 0\n",
				"pdftoppm":  fmt.Sprintf("#!/bin/sh\n[ \"$2\" -le %d ] && printf 'page-%%s' \"$2\"\n", count),
			} {
				if err := os.WriteFile(filepath.Join(bin, tool), []byte(script), 0700); err != nil {
					t.Fatal(err)
				}
			}
			e := NewEngine(pdfOCRFunc(func(_ context.Context, b []byte) (string, error) { return string(b), nil }), nil, nil)
			text, pages, err := e.DocumentTextWithCoverage(t.Context(), []byte("%PDF-1.4\n"), "application/pdf")
			if err != nil || pages != min(count, 3) || !strings.Contains(text, fmt.Sprintf("page-%d", pages)) || strings.Contains(text, "page-4") {
				t.Fatalf("pages=%d text=%q err=%v", pages, text, err)
			}
		})
	}
}
