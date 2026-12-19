package intake

import (
	"bytes"
	"compress/zlib"
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"
	"unicode/utf8"

	"checkin/server/internal/documenttool"
	"checkin/server/internal/domain"
)

var (
	pdfTextLiteral_RE = regexp.MustCompile(`(?s)\(((?:\\.|[^\\)])*)\)\s*(?:Tj|')`)
	pdfTextArray_RE   = regexp.MustCompile(`(?s)\[((?:\\.|[^\]])*)\]\s*TJ`)
	pdfArrayString_RE = regexp.MustCompile(`(?s)\(((?:\\.|[^\\)])*)\)|<([0-9A-Fa-f\s]+)>`)
	pdfQueue          = documenttool.NewQueue(1, 1, documenttool.DefaultWait)
	ErrPDFBusy        = errors.New("another PDF is being processed")
)

const (
	maxPDFTextBytes = 512 << 10
	maxPDFScanBytes = 16 << 20
	maxPDFPageBytes = 8 << 20
)

func beginPDF(ctx context.Context, data []byte, timeout time.Duration) (context.Context, func(), error) {
	if err := ctx.Err(); err != nil {
		return nil, nil, err
	}
	if len(data) > domain.MaxAttachmentBytes || !bytes.HasPrefix(data, []byte("%PDF-")) {
		return nil, nil, errors.New("invalid PDF document")
	}
	release, err := pdfQueue.Acquire(ctx, ErrPDFBusy)
	if err != nil {
		return nil, nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	return ctx, func() {
		cancel()
		release()
	}, nil
}

func PDFText(ctx context.Context, data []byte) (string, error) {
	ctx, finish, err := beginPDF(ctx, data, 20*time.Second)
	if err != nil {
		return "", err
	}
	defer finish()
	return pdfText(ctx, data)
}

func pdfText(ctx context.Context, data []byte) (string, error) {
	release, err := documenttool.Acquire(ctx, ErrPDFBusy)
	if err != nil {
		return "", err
	}
	defer release()
	if binary, err := exec.LookPath("pdftotext"); err == nil {
		commandCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
		text, runErr := runPDFTool(commandCtx, binary, data, maxPDFTextBytes, "-layout", "-", "-")
		commandErr := commandCtx.Err()
		cancel()
		if commandErr != nil {
			return "", commandErr
		}
		var exitErr *exec.ExitError
		if errors.As(runErr, &exitErr) && exitErr.ExitCode() > 0 && exitErr.ExitCode() < 126 {
			return extractBuiltinPDFText(ctx, data)
		}
		return string(text), runErr
	}
	return extractBuiltinPDFText(ctx, data)
}

func extractBuiltinPDFText(ctx context.Context, data []byte) (string, error) {
	var out strings.Builder
	offset := 0
	scanBytes := 0
	for offset < len(data) {
		if err := ctx.Err(); err != nil {
			return "", err
		}
		rel := bytes.Index(data[offset:], []byte("stream"))
		if rel < 0 {
			break
		}
		start := offset + rel + len("stream")
		if start < len(data) && data[start] == '\r' {
			start++
		}
		if start < len(data) && data[start] == '\n' {
			start++
		}
		endRel := bytes.Index(data[start:], []byte("endstream"))
		if endRel < 0 {
			break
		}
		end := start + endRel
		payload := bytes.TrimRight(data[start:end], "\r\n")
		dictionaryStart := max(0, offset+rel-1024)
		dictionary := data[dictionaryStart : offset+rel]
		if bytes.Contains(dictionary, []byte("FlateDecode")) {
			reader, err := zlib.NewReader(bytes.NewReader(payload))
			if err == nil {
				limit := min(2<<20, maxPDFScanBytes-scanBytes)
				payload, err = io.ReadAll(io.LimitReader(reader, int64(limit)+1))
				reader.Close()
				if len(payload) > limit {
					return "", errors.New("PDF decompression limit exceeded")
				}
				if err != nil {
					payload = nil
				}
			} else {
				payload = nil
			}
		}
		scanBytes += len(payload)
		if scanBytes > maxPDFScanBytes {
			return "", errors.New("PDF scan limit exceeded")
		}
		for match := range pdfMatches(pdfTextLiteral_RE, payload) {
			if !writePDFLine(&out, decodePDFLiteral(match[1])) {
				return "", errors.New("PDF text limit exceeded")
			}
		}
		for match := range pdfMatches(pdfTextArray_RE, payload) {
			var line strings.Builder
			for item := range pdfMatches(pdfArrayString_RE, match[1]) {
				if len(item[1]) > 0 {
					line.WriteString(decodePDFLiteral(item[1]))
				} else {
					line.WriteString(decodePDFHex(item[2]))
				}
				if line.Len() > maxPDFTextBytes {
					return "", errors.New("PDF text limit exceeded")
				}
			}
			if !writePDFLine(&out, line.String()) {
				return "", errors.New("PDF text limit exceeded")
			}
		}
		offset = end + len("endstream")
	}
	return strings.TrimSpace(out.String()), ctx.Err()
}

func pdfMatches(pattern *regexp.Regexp, data []byte) func(func([][]byte) bool) {
	return func(yield func([][]byte) bool) {
		for len(data) > 0 {
			match := pattern.FindSubmatchIndex(data)
			if match == nil {
				return
			}
			groups := make([][]byte, len(match)/2)
			for i := range groups {
				if start := match[2*i]; start >= 0 {
					groups[i] = data[start:match[2*i+1]]
				}
			}
			if !yield(groups) {
				return
			}
			data = data[match[1]:]
		}
	}
}

func writePDFLine(out *strings.Builder, value string) bool {
	value = strings.TrimSpace(value)
	if value == "" {
		return true
	}
	if out.Len()+len(value)+1 > maxPDFTextBytes {
		return false
	}
	out.WriteString(value)
	out.WriteByte('\n')
	return true
}

func decodePDFLiteral(raw []byte) string {
	var out []byte
	for i := 0; i < len(raw); i++ {
		if raw[i] != '\\' {
			out = append(out, raw[i])
			continue
		}
		i++
		if i >= len(raw) {
			break
		}
		switch raw[i] {
		case 'n':
			out = append(out, '\n')
		case 'r':
			out = append(out, '\r')
		case 't':
			out = append(out, '\t')
		case 'b':
			out = append(out, '\b')
		case 'f':
			out = append(out, '\f')
		case '\n':
		case '\r':
			if i+1 < len(raw) && raw[i+1] == '\n' {
				i++
			}
		default:
			if raw[i] >= '0' && raw[i] <= '7' {
				value := int(raw[i] - '0')
				for count := 1; count < 3 && i+1 < len(raw) && raw[i+1] >= '0' && raw[i+1] <= '7'; count++ {
					i++
					value = value*8 + int(raw[i]-'0')
				}
				out = append(out, byte(value))
			} else {
				out = append(out, raw[i])
			}
		}
	}
	return decodePDFTextBytes(out)
}

func decodePDFHex(raw []byte) string {
	compact := strings.Map(func(r rune) rune {
		if r == ' ' || r == '\t' || r == '\r' || r == '\n' {
			return -1
		}
		return r
	}, string(raw))
	if len(compact)%2 != 0 {
		compact += "0"
	}
	decoded, err := hex.DecodeString(compact)
	if err != nil {
		return ""
	}
	return decodePDFTextBytes(decoded)
}

func decodePDFTextBytes(raw []byte) string {
	if len(raw) >= 2 && raw[0] == 0xFE && raw[1] == 0xFF {
		values := make([]uint16, 0, (len(raw)-2)/2)
		for i := 2; i+1 < len(raw); i += 2 {
			values = append(values, uint16(raw[i])<<8|uint16(raw[i+1]))
		}
		return string(utf16.Decode(values))
	}
	if utf8.Valid(raw) {
		return string(raw)
	}
	runes := make([]rune, len(raw))
	for i, b := range raw {
		runes[i] = rune(b)
	}
	return string(runes)
}

func renderPDFPage(ctx context.Context, binary string, data []byte, page int) ([]byte, error) {
	release, err := documenttool.Acquire(ctx, ErrPDFBusy)
	if err != nil {
		return nil, err
	}
	defer release()
	number := strconv.Itoa(page)
	return runPDFTool(ctx, binary, data, maxPDFPageBytes, "-f", number, "-l", number, "-singlefile", "-scale-to", "2200", "-gray", "-png", "-")
}

func runPDFTool(ctx context.Context, binary string, data []byte, limit int, args ...string) ([]byte, error) {
	cmd := documenttool.Command(ctx, binary, args...)
	cmd.Stdin = bytes.NewReader(data)
	var stdout bytes.Buffer
	cmd.Stdout = &limitedWriter{w: &stdout, remaining: limit + 1}
	err := cmd.Run()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if stdout.Len() > limit {
		return nil, fmt.Errorf("%s output limit exceeded", binary)
	}
	return stdout.Bytes(), err
}

type limitedWriter struct {
	w         io.Writer
	remaining int
}

func (w *limitedWriter) Write(p []byte) (int, error) {
	if w.remaining <= 0 {
		return len(p), nil
	}
	if len(p) > w.remaining {
		_, _ = w.w.Write(p[:w.remaining])
		w.remaining = 0
		return len(p), nil
	}
	n, err := w.w.Write(p)
	w.remaining -= n
	return len(p), err
}
