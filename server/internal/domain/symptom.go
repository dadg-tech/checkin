package domain

import (
	"bytes"
	"net/http"
	"strings"
)

const (
	ChatModeSymptom TelegramChatMode = "symptom"
	MaxSymptomNote                   = 500
)

type Symptom struct {
	ID          int64  `json:"id"`
	Date        string `json:"date"`
	OdometerKm  *int64 `json:"odometerKm"`
	Note        string `json:"note"`
	FilePath    string `json:"-"`
	ContentType string `json:"contentType,omitempty"`
	FileDigest  []byte `json:"-"`
}

func ValidateSymptom(s Symptom) error {
	if strings.TrimSpace(s.Note) == "" || strings.ContainsRune(s.Note, 0) {
		return &ValidationError{"note", "Опишите, что вы заметили."}
	}
	if err := ValidateLength("note", s.Note, MaxSymptomNote); err != nil {
		return err
	}
	if s.OdometerKm != nil && *s.OdometerKm <= 0 {
		return &ValidationError{"odometerKm", "Укажите положительный пробег."}
	}
	return ValidateDate("date", s.Date)
}

// SymptomMediaType accepts supported containers by signature. Never serve the
// sender's filename or MIME header. Telegram uses MP4 for both audio and video notes.
func SymptomMediaType(data []byte, videoNote bool) (string, string) {
	contentType := http.DetectContentType(data)
	if videoNote {
		if contentType == "video/mp4" {
			return "video/mp4", ".mp4"
		}
		return "", ""
	}
	switch contentType {
	case "image/jpeg":
		return "image/jpeg", ".jpg"
	case "image/png":
		return "image/png", ".png"
	case "image/webp":
		return "image/webp", ".webp"
	case "application/ogg":
		return "audio/ogg", ".ogg"
	case "audio/mpeg":
		return "audio/mpeg", ".mp3"
	case "audio/wave":
		return "audio/wav", ".wav"
	case "video/mp4":
		return "audio/mp4", ".m4a"
	}
	// Some M4A files have no mp4-compatible brand. MP3 may start directly
	// with a layer III frame instead of an ID3 tag.
	if len(data) >= 12 && bytes.Equal(data[4:12], []byte("ftypM4A ")) {
		return "audio/mp4", ".m4a"
	}
	if len(data) >= 4 && data[0] == 0xff && data[1]&0xe6 == 0xe2 && data[1]&0x18 != 0x08 &&
		data[2]&0xf0 != 0xf0 && data[2]&0x0c != 0x0c {
		return "audio/mpeg", ".mp3"
	}
	return "", ""
}
