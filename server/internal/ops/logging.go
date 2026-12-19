package ops

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"log/slog"
	"net"
	"os"
	"strings"
)

type requestIDKey struct{}

// ConfigureLogging installs structured JSON logging (slog.NewJSONHandler) as the process default.
// LOG_FORMAT=text switches to TextHandler for local development; LOG_LEVEL supports debug/info/warn/error.
func ConfigureLogging(out io.Writer, format, level string) *slog.Logger {
	if out == nil {
		out = os.Stderr
	}
	lvl := parseLogLevel(level)
	opts := &slog.HandlerOptions{Level: lvl, ReplaceAttr: func(_ []string, attr slog.Attr) slog.Attr {
		switch attr.Key {
		case "error", "reason":
			if err, ok := attr.Value.Any().(error); ok {
				return slog.String(attr.Key, ErrorCode(err, "failed"))
			}
			return slog.String(attr.Key, "failed")
		case "detail", "panic", "stack", "stacks":
			return slog.Attr{}
		default:
			return attr
		}
	}}
	var handler slog.Handler
	if strings.EqualFold(strings.TrimSpace(format), "text") {
		handler = slog.NewTextHandler(out, opts)
	} else {
		handler = slog.NewJSONHandler(out, opts)
	}
	logger := slog.New(handler).With("service", "checkin-app")
	slog.SetDefault(logger)
	return logger
}

func parseLogLevel(raw string) slog.Level {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "debug":
		return slog.LevelDebug
	case "warn", "warning":
		return slog.LevelWarn
	case "error":
		return slog.LevelError
	default:
		return slog.LevelInfo
	}
}

func WithRequestID(ctx context.Context, id string) context.Context {
	return context.WithValue(ctx, requestIDKey{}, id)
}

func RequestID(ctx context.Context) string {
	if id, ok := ctx.Value(requestIDKey{}).(string); ok {
		return id
	}
	return ""
}

func GenerateRequestID() string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

func ErrorCode(err error, fallback string) string {
	switch {
	case errors.Is(err, context.Canceled):
		return fallback + "_canceled"
	case errors.Is(err, context.DeadlineExceeded):
		return fallback + "_timeout"
	}
	var netErr net.Error
	if errors.As(err, &netErr) {
		if netErr.Timeout() {
			return fallback + "_timeout"
		}
		return fallback + "_network"
	}
	return fallback
}
