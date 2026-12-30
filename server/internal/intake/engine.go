package intake

import (
	"context"
	"errors"
	"os/exec"
	"strings"
	"time"

	"checkin/server/internal/domain"
)

var (
	ErrNoText        = errors.New("no text found in document")
	ErrNoTranscriber = errors.New("voice transcription is not configured")
)

type TextRecognizer interface {
	RecognizeText(context.Context, []byte) (string, error)
}

type Transcriber interface {
	Transcribe(context.Context, []byte, string) (string, error)
}

// ExternalTranscriber provides remote speech-to-text. The engine requires a
// provider-specific VoiceDisclosure before it can send audio. It deliberately
// has no Transcribe method matching local Transcriber so a remote provider
// can never be used to bypass consent.
type ExternalTranscriber interface {
	Configured() bool
	VoiceDisclosure() (string, string)
	TranscribeExternal(ctx context.Context, data []byte, contentType string, record func(context.Context, string, string, string, domain.AICallStatus, int64)) (string, error)
}

type Engine struct {
	ocr         TextRecognizer
	transcriber Transcriber
	remoteVoice ExternalTranscriber
}

func NewEngine(ocr TextRecognizer, transcriber Transcriber, remoteVoice ExternalTranscriber) *Engine {
	return &Engine{ocr: ocr, transcriber: transcriber, remoteVoice: remoteVoice}
}

func (e *Engine) CanTranscribe() bool {
	return e != nil && (e.transcriber != nil || (e.remoteVoice != nil && e.remoteVoice.Configured()))
}

func (e *Engine) VoiceDisclosure() (host, consentKey string) {
	if e == nil || e.transcriber != nil || e.remoteVoice == nil {
		return "", ""
	}
	return e.remoteVoice.VoiceDisclosure()
}

// DocumentText performs local extraction only. Callers can identify private
// documents before saving an attachment or invoking a structured parser.
func (e *Engine) DocumentText(ctx context.Context, data []byte, contentType string) (string, error) {
	text, _, err := e.DocumentTextWithCoverage(ctx, data, contentType)
	return text, err
}

// DocumentTextWithCoverage reports the consecutive scanned pages actually sent to OCR.
// Embedded PDF text and single images have no scanned page count.
func (e *Engine) DocumentTextWithCoverage(ctx context.Context, data []byte, contentType string) (string, int, error) {
	pages := 0
	if contentType != "application/pdf" {
		if e == nil || e.ocr == nil {
			return "", 0, ErrNoText
		}
		text, err := e.ocr.RecognizeText(ctx, data)
		return text, 0, err
	}
	ctx, finish, err := beginPDF(ctx, data, 38*time.Second)
	if err != nil {
		return "", 0, err
	}
	defer finish()
	text, err := pdfText(ctx, data)
	if err != nil {
		return "", 0, err
	}
	if strings.TrimSpace(text) == "" && e != nil && e.ocr != nil {
		if binary, lookErr := exec.LookPath("pdftoppm"); lookErr == nil {
			for page := 1; page <= 3; page++ {
				image, renderErr := renderPDFPage(ctx, binary, data, page)
				if ctx.Err() != nil {
					return "", 0, ctx.Err()
				}
				if renderErr != nil || len(image) == 0 {
					break
				}
				pageText, ocrErr := e.ocr.RecognizeText(ctx, image)
				if ocrErr != nil {
					return "", 0, ocrErr
				}
				if len(text)+len(pageText)+1 > maxPDFTextBytes {
					return "", 0, errors.New("PDF OCR text limit exceeded")
				}
				pages = page
				text += "\n" + pageText
			}
		}
	}
	if strings.TrimSpace(text) == "" {
		return "", 0, ErrNoText
	}
	return text, pages, nil
}

// TranscribeVoice lets the chat route questions before attempting to parse an entry.
func (e *Engine) TranscribeVoice(ctx context.Context, data []byte, contentType, caption string) (string, error) {
	if e == nil || e.transcriber == nil {
		return "", ErrNoTranscriber
	}
	text, err := e.transcriber.Transcribe(ctx, data, contentType)
	return appendCaption(text, caption), err
}

type ExternalMetricRecorder func(context.Context, string, string, string, domain.AICallStatus, int64)

func (e *Engine) TranscribeExternalVoice(ctx context.Context, consentKey string, data []byte, contentType, caption string, record ...ExternalMetricRecorder) (string, error) {
	_, expected := e.VoiceDisclosure()
	if expected == "" || consentKey != expected {
		return "", errors.New("external transcription requires consent")
	}
	if !e.remoteVoice.Configured() {
		return appendCaption("", caption), ErrNoTranscriber
	}
	var write func(context.Context, string, string, string, domain.AICallStatus, int64)
	if len(record) > 0 {
		write = func(ctx context.Context, feature, model, host string, status domain.AICallStatus, latency int64) {
			for _, recorder := range record {
				if recorder != nil {
					recorder(ctx, feature, model, host, status, latency)
				}
			}
		}
	}
	text, err := e.remoteVoice.TranscribeExternal(ctx, data, contentType, write)
	return appendCaption(text, caption), err
}

func appendCaption(text, caption string) string {
	if strings.TrimSpace(caption) != "" {
		text += "\n" + caption
	}
	return strings.TrimSpace(text)
}

func Confident(data domain.IntakeData) bool {
	if data.Amount > 0 || data.OdometerKm != nil {
		return true
	}
	for _, work := range data.Works {
		if strings.TrimSpace(work.Title) != "" {
			return true
		}
	}
	return false
}
