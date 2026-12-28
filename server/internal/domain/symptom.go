package domain

import (
	"bytes"
	"math"
	"net/http"
	"strings"
)

const (
	ChatModeSymptom TelegramChatMode = "symptom"
	MaxSymptomNote                   = 500
)

type DrivingCondition string

const (
	DrivingColdStart DrivingCondition = "cold_start"
	DrivingBumps     DrivingCondition = "bumps"
	DrivingUnderLoad DrivingCondition = "under_load"
	DrivingBraking   DrivingCondition = "braking"
	DrivingIdle      DrivingCondition = "idle"
	DrivingHighway   DrivingCondition = "highway"
)

func (c DrivingCondition) Valid() bool {
	switch c {
	case DrivingColdStart, DrivingBumps, DrivingUnderLoad, DrivingBraking, DrivingIdle, DrivingHighway:
		return true
	}
	return false
}

type Symptom struct {
	ID                int64              `json:"id"`
	Date              string             `json:"date"`
	OdometerKm        *int64             `json:"odometerKm"`
	Note              string             `json:"note"`
	AmbientTempC      *int               `json:"ambientTempC"`
	DrivingConditions []DrivingCondition `json:"drivingConditions"`
	FilePath          string             `json:"-"`
	ContentType       string             `json:"contentType,omitempty"`
	FileDigest        []byte             `json:"-"`
}

type SymptomAttachment struct {
	ID          int64    `json:"id"`
	SymptomID   int64    `json:"symptomId"`
	MediaKind   string   `json:"mediaKind"`
	FilePath    string   `json:"-"`
	ContentType string   `json:"contentType"`
	FileDigest  []byte   `json:"-"`
	DurationSec *float64 `json:"durationSec"`
	SizeBytes   int64    `json:"sizeBytes"`
	CreatedAt   string   `json:"createdAt"`
}

type SymptomPrivateNote struct {
	Date string `json:"date"`
	Text string `json:"text"`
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
	if s.AmbientTempC != nil && (*s.AmbientTempC < -100 || *s.AmbientTempC > 100) {
		return &ValidationError{"ambientTempC", "Укажите температуру воздуха от -100 до 100 °C."}
	}
	for _, condition := range s.DrivingConditions {
		if !condition.Valid() {
			return &ValidationError{"drivingConditions", "Выберите допустимые условия движения."}
		}
	}
	return ValidateDate("date", s.Date)
}

// SymptomMediaKindForContentType maps every allowed symptom attachment MIME to
// its media kind.
func SymptomMediaKindForContentType(contentType string) (string, bool) {
	switch contentType {
	case "audio/mpeg", "audio/mp4", "audio/ogg", "audio/webm", "audio/wav":
		return "audio", true
	case "video/mp4", "video/webm", "video/quicktime":
		return "video", true
	case "image/jpeg", "image/png", "image/webp":
		return "photo", true
	default:
		return "", false
	}
}

func ValidateSymptomAttachment(a SymptomAttachment) error {
	kind, ok := SymptomMediaKindForContentType(a.ContentType)
	if !ok {
		return &ValidationError{"contentType", "Поддерживаются фото, аудио и видео в допустимых форматах."}
	}
	if a.MediaKind != kind {
		return &ValidationError{"mediaKind", "Тип медиа не соответствует формату файла."}
	}
	if a.SizeBytes <= 0 || a.SizeBytes > MaxAttachmentBytes {
		return &ValidationError{"file", "Файл должен быть непустым и не больше 10 МБ."}
	}
	if len(a.FileDigest) != 32 {
		return &ValidationError{"file", "Не удалось проверить файл."}
	}
	if a.DurationSec != nil && (math.IsNaN(*a.DurationSec) || math.IsInf(*a.DurationSec, 0) || *a.DurationSec < 0) {
		return &ValidationError{"durationSec", "Укажите положительную длительность."}
	}
	return nil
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

// SymptomAttachmentMediaType identifies audio, video and photo attachments
// strictly by container signature. hint only disambiguates containers that
// can carry both audio and video (MP4 and WebM); it never accepts a file on
// its own.
func SymptomAttachmentMediaType(data []byte, hint string) (string, string, string) {
	if len(data) == 0 {
		return "", "", ""
	}
	hint = strings.ToLower(hint)
	// ISO Base Media (MP4/M4A) and QuickTime share the ftyp box.
	if len(data) >= 12 && bytes.Equal(data[4:8], []byte("ftyp")) {
		brand := string(data[8:12])
		switch brand {
		case "qt  ":
			return "video", "video/quicktime", ".mov"
		case "M4A ", "M4B ", "M4P ":
			return "audio", "audio/mp4", ".m4a"
		}
		if strings.Contains(hint, "audio") || strings.Contains(hint, ".m4a") {
			return "audio", "audio/mp4", ".m4a"
		}
		if strings.Contains(hint, "quicktime") || strings.Contains(hint, ".mov") {
			return "video", "video/quicktime", ".mov"
		}
		return "video", "video/mp4", ".mp4"
	}
	if len(data) >= 8 {
		atom := string(data[4:8])
		if atom == "moov" || atom == "wide" || atom == "mdat" || atom == "free" || atom == "skip" {
			return "video", "video/quicktime", ".mov"
		}
	}
	// EBML/WebM. The DocType marker distinguishes WebM from other Matroska.
	if len(data) >= 4 && bytes.Equal(data[:4], []byte{0x1a, 0x45, 0xdf, 0xa3}) {
		if !bytes.Contains(data, []byte("webm")) && !strings.Contains(hint, "webm") {
			return "", "", ""
		}
		if bytes.Contains(data, []byte("A_OPUS")) || bytes.Contains(data, []byte("A_VORBIS")) || bytes.Contains(data, []byte("A_AAC")) {
			return "audio", "audio/webm", ".webm"
		}
		if bytes.Contains(data, []byte("V_VP8")) || bytes.Contains(data, []byte("V_VP9")) || bytes.Contains(data, []byte("V_AV1")) {
			return "video", "video/webm", ".webm"
		}
		if strings.Contains(hint, "audio") {
			return "audio", "audio/webm", ".webm"
		}
		return "video", "video/webm", ".webm"
	}
	contentType := http.DetectContentType(data)
	switch contentType {
	case "image/jpeg":
		return "photo", "image/jpeg", ".jpg"
	case "image/png":
		return "photo", "image/png", ".png"
	case "image/webp":
		return "photo", "image/webp", ".webp"
	case "application/ogg", "audio/ogg":
		return "audio", "audio/ogg", ".ogg"
	case "audio/mpeg":
		return "audio", "audio/mpeg", ".mp3"
	case "audio/wave", "audio/wav", "audio/x-wav":
		return "audio", "audio/wav", ".wav"
	case "video/mp4":
		if strings.Contains(hint, "audio") {
			return "audio", "audio/mp4", ".m4a"
		}
		return "video", "video/mp4", ".mp4"
	case "video/webm":
		if strings.Contains(hint, "audio") {
			return "audio", "audio/webm", ".webm"
		}
		return "video", "video/webm", ".webm"
	}
	if len(data) >= 12 && bytes.Equal(data[:4], []byte("RIFF")) && bytes.Equal(data[8:12], []byte("WAVE")) {
		return "audio", "audio/wav", ".wav"
	}
	if bytes.HasPrefix(data, []byte("OggS")) {
		return "audio", "audio/ogg", ".ogg"
	}
	if bytes.HasPrefix(data, []byte("ID3")) {
		return "audio", "audio/mpeg", ".mp3"
	}
	if len(data) >= 4 && data[0] == 0xff && data[1]&0xe6 == 0xe2 && data[1]&0x18 != 0x08 &&
		data[2]&0xf0 != 0xf0 && data[2]&0x0c != 0x0c {
		return "audio", "audio/mpeg", ".mp3"
	}
	return "", "", ""
}
