package intake

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"mime"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/outbound"
)

type WhisperCLI struct {
	binary string
	model  string
}

func NewWhisperCLI(modelPath string) (*WhisperCLI, error) {
	if strings.TrimSpace(modelPath) == "" {
		return nil, errors.New("WHISPER_MODEL_PATH is required")
	}
	info, err := os.Stat(modelPath)
	if err != nil || info.IsDir() {
		return nil, errors.New("whisper model file is not readable")
	}
	binary, err := exec.LookPath("whisper-cli")
	if err != nil {
		return nil, errors.New("whisper-cli binary not found in PATH")
	}
	return &WhisperCLI{binary: binary, model: modelPath}, nil
}

// ValidateAudioContainer checks that the stored bytes match the declared audio
// container and returns the ffmpeg demuxer for that container.
func ValidateAudioContainer(data []byte, mediaType string) (string, error) {
	if parsed, _, err := mime.ParseMediaType(mediaType); err == nil {
		mediaType = parsed
	}
	mediaType = strings.ToLower(strings.TrimSpace(mediaType))
	switch mediaType {
	case "audio/webm":
		if bytes.HasPrefix(data, []byte{0x1A, 0x45, 0xDF, 0xA3}) {
			return "matroska,webm", nil
		}
	case "audio/mp4", "audio/m4a", "audio/x-m4a":
		if len(data) >= 12 && string(data[4:8]) == "ftyp" {
			return "mov,mp4,m4a,3gp,3g2,mj2", nil
		}
	case "audio/ogg", "application/ogg":
		if bytes.HasPrefix(data, []byte("OggS")) {
			return "ogg", nil
		}
	case "audio/wav", "audio/x-wav":
		if len(data) >= 12 && string(data[:4]) == "RIFF" && string(data[8:12]) == "WAVE" {
			return "wav", nil
		}
	case "audio/flac", "audio/x-flac":
		if bytes.HasPrefix(data, []byte("fLaC")) {
			return "flac", nil
		}
	case "audio/mpeg":
		if bytes.HasPrefix(data, []byte("ID3")) || (len(data) >= 2 && data[0] == 0xFF && (data[1]&0xE0) == 0xE0) {
			return "mp3", nil
		}
	default:
		return "", fmt.Errorf("unsupported audio MIME type %q", mediaType)
	}
	return "", fmt.Errorf("audio bytes do not match %s container", mediaType)
}

func (w *WhisperCLI) Transcribe(ctx context.Context, data []byte, contentType string) (string, error) {
	if len(data) == 0 || len(data) > domain.MaxAttachmentBytes {
		return "", errors.New("invalid audio size")
	}
	mediaType, _, err := mime.ParseMediaType(contentType)
	if err != nil {
		mediaType = strings.TrimSpace(contentType)
	}
	ext := outbound.AudioExtension(mediaType)
	if ext == "" {
		return "", errors.New("unsupported audio MIME type")
	}
	demuxer, err := ValidateAudioContainer(data, mediaType)
	if err != nil {
		return "", err
	}
	dir, err := os.MkdirTemp("", "checkin-voice-*")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(dir)
	input := filepath.Join(dir, "voice"+ext)
	if err := os.WriteFile(input, data, 0600); err != nil {
		return "", err
	}
	if ext != ".ogg" && ext != ".mp3" && ext != ".wav" && ext != ".flac" {
		ffmpeg, err := exec.LookPath("ffmpeg")
		if err != nil {
			return "", errors.New("ffmpeg is required for this audio format")
		}
		convertCtx, cancelConvert := context.WithTimeout(ctx, 30*time.Second)
		converted := filepath.Join(dir, "voice-16k.wav")
		cmd := exec.CommandContext(convertCtx, ffmpeg,
			"-v", "error", "-protocol_whitelist", "file", "-f", demuxer, "-t", "120",
			"-i", input, "-vn", "-sn", "-dn", "-ac", "1", "-ar", "16000", converted)
		err = cmd.Run()
		cancelConvert()
		if err != nil {
			return "", errors.New("ffmpeg could not convert audio")
		}
		input = converted
	}
	commandCtx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	cmd := exec.CommandContext(commandCtx, w.binary, "-np", "-nt", "-l", "auto", "-m", w.model, input)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &limitedWriter{w: &stdout, remaining: 128 << 10}
	cmd.Stderr = &limitedWriter{w: &stderr, remaining: 8 << 10}
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		return "", fmt.Errorf("whisper transcription failed: %s", strings.TrimSpace(stderr.String()))
	}
	text := strings.TrimSpace(stdout.String())
	if text == "" {
		return "", errors.New("whisper returned empty transcript")
	}
	return text, nil
}
