package botchat

import (
	"context"
	"io"
	"os"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/symptomreport"
)

// Stage the whole document before sending so an oversized or missing recording
// never produces an incomplete document in the chat.
func (s *chatSession) uploadReport(ctx context.Context, entries []domain.Symptom, caption OutgoingMessage) error {
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	file, err := os.CreateTemp("", "checkin-sto-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	defer file.Close()
	limited := &reportWriter{w: file, remaining: 49 << 20}
	if err := symptomreport.Write(ctx, limited, s.files, s.active.Name, entries); err != nil {
		return err
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return err
	}
	return s.messenger.SendDocument(ctx, s.state.ChatID, symptomreport.Filename, file, caption)
}

type reportWriter struct {
	w         io.Writer
	remaining int
}

func (r *reportWriter) Write(p []byte) (int, error) {
	if len(p) > r.remaining {
		return 0, errTelegramFileTooLarge
	}
	r.remaining -= len(p)
	return r.w.Write(p)
}
