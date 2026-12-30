package httpapi

import (
	"errors"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"checkin/server/internal/domain"
	"checkin/server/internal/intake"
)

const (
	maxVoiceTextRunes        = 1500
	maxVoiceConcurrency      = 4
	voiceLimitPerMinute      = 20
	voiceOdometerWarningText = "Пробег меньше последнего записанного"
)

type voiceStatusResponse struct {
	AudioAvailable    bool   `json:"audioAvailable"`
	AIParserAvailable bool   `json:"aiParserAvailable"`
	AIProvider        string `json:"aiProvider,omitempty"`
	ExternalHost      string `json:"externalHost,omitempty"`
	ConsentKey        string `json:"consentKey,omitempty"`
}

type voiceParsedExpenseDraft struct {
	Category      domain.Category `json:"category"`
	AmountKopecks domain.Kopecks  `json:"amountKopecks"`
	LitersML      *int64          `json:"litersMl,omitempty"`
	OdometerKm    *int64          `json:"odometerKm,omitempty"`
	FullTank      bool            `json:"fullTank,omitempty"`
	Date          string          `json:"date"`
	Comment       string          `json:"comment"`
	Warnings      []string        `json:"warnings,omitempty"`
}

type voiceParseResponse struct {
	Transcript string                    `json:"transcript"`
	Parser     string                    `json:"parser"`
	Items      []voiceParsedExpenseDraft `json:"items"`
	Warnings   []string                  `json:"warnings"`
}

func (a *aiAPI) registerVoice(registerCar func(string, ...carRoute)) {
	registerCar("/voice/status", carRead("GET", a.voiceStatus))
	registerCar("/voice/parse", carRecord("POST", a.voiceParse))
}

func (a *aiAPI) voiceStatus(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	if !scope.WritesAllowed {
		sendJSON(w, http.StatusOK, voiceStatusResponse{})
		return
	}
	car, err := scope.aiCar.Car(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	if car.ArchivedAt != nil {
		sendJSON(w, http.StatusOK, voiceStatusResponse{})
		return
	}
	status := voiceStatusResponse{
		AudioAvailable:    a.intake != nil && a.intake.CanTranscribe(),
		AIParserAvailable: a.ai.HasAssistant() && a.aiAvailable(r, false),
	}
	if status.AIParserAvailable {
		status.AIProvider = a.ai.AssistantHost()
	}
	if host, consentKey := a.intake.VoiceDisclosure(); host != "" {
		status.AudioAvailable = a.aiAvailable(r, false)
		if status.AudioAvailable {
			status.ExternalHost = host
			status.ConsentKey = consentKey
		}
	}
	sendJSON(w, http.StatusOK, status)
}

func (a *aiAPI) takeVoiceSlot() bool {
	select {
	case a.voiceSlots <- struct{}{}:
		return true
	default:
		return false
	}
}

type voiceAudioUpload struct {
	data      []byte
	mediaType string
	consent   string
	external  bool
}

func (a *aiAPI) voiceParse(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	if !scope.WritesAllowed {
		handleError(w, r, domain.ErrAccessReadOnly)
		return
	}
	car, err := scope.aiCar.Car(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	if car.ArchivedAt != nil {
		sendError(w, http.StatusForbidden, "forbidden", "Машина в архиве — голосовой ввод расходов недоступен.", "")
		return
	}

	mediaType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	var (
		transcript string
		useAI      bool
		upload     voiceAudioUpload
		hasAudio   bool
	)
	switch mediaType {
	case "application/json":
		var input struct {
			Text  string `json:"text"`
			UseAI bool   `json:"useAi"`
		}
		if !decodeJSON(w, r, &input) {
			return
		}
		text, message := normalizeVoiceTranscript(input.Text, true)
		if message != "" {
			sendError(w, http.StatusBadRequest, "validation_error", message, "text")
			return
		}
		transcript = text
		useAI = input.UseAI
		if useAI && !a.requireAIClub(w, r) {
			return
		}
	case "multipart/form-data":
		if _, consentKey := a.intake.VoiceDisclosure(); consentKey != "" && !a.requireAIClub(w, r) {
			return
		}
		parsed, ok := a.readVoiceAudio(w, r)
		if !ok {
			return
		}
		upload = parsed
		hasAudio = true
	default:
		sendError(w, http.StatusUnsupportedMediaType, "invalid_audio", "Передайте текст в JSON или аудиозапись в multipart/form-data.", "audio")
		return
	}

	if !a.takeVoiceSlot() {
		w.Header().Set("Retry-After", "5")
		sendError(w, http.StatusTooManyRequests, "voice_busy", "Сервер занят распознаванием. Повторите через несколько секунд.", "")
		return
	}
	defer func() { <-a.voiceSlots }()
	if !a.voiceLimit.allow(strconv.FormatInt(int64(scope.ActorID), 10), time.Now(), voiceLimitPerMinute) {
		w.Header().Set("Retry-After", "60")
		sendError(w, http.StatusTooManyRequests, "voice_limit", "Слишком много запросов голосового ввода. Подождите минуту.", "")
		return
	}

	if hasAudio {
		text, ok := a.transcribeVoiceUpload(w, r, upload)
		if !ok {
			return
		}
		transcript = text
		// Audio uploads always parse locally so the user reviews the transcript
		// before explicitly opting into AI parsing on the JSON text path.
		useAI = false
	}

	now := time.Now()
	today := now.Format(time.DateOnly)
	if useAI && a.ai.HasAssistant() {
		drafts, err := a.ai.ParseVoiceExpenses(r.Context(), aiScope(r), transcript, car.OdometerKm, today)
		if sendAIQuotaError(w, err) {
			return
		}
		if err == nil {
			sendVoiceParse(w, transcript, "ai", enrichVoiceDrafts(drafts, car.OdometerKm), []string{})
			return
		}
	}
	result := intake.ParseBatchText(transcript, now)
	sendVoiceParse(w, transcript, "local", enrichVoiceDrafts(result.Items, car.OdometerKm), result.Warnings)
}

func (a *aiAPI) readVoiceAudio(w http.ResponseWriter, r *http.Request) (voiceAudioUpload, bool) {
	r.Body = http.MaxBytesReader(w, r.Body, domain.MaxAttachmentBytes+(64<<10))
	if err := r.ParseMultipartForm(1 << 20); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			attachmentTooLarge(w)
		} else {
			sendError(w, http.StatusBadRequest, "invalid_audio", "Добавьте голосовую запись в поле audio.", "audio")
		}
		return voiceAudioUpload{}, false
	}
	defer r.MultipartForm.RemoveAll()

	file, header, err := r.FormFile("audio")
	if err != nil {
		sendError(w, http.StatusBadRequest, "invalid_audio", "Добавьте голосовую запись в поле audio.", "audio")
		return voiceAudioUpload{}, false
	}
	defer file.Close()
	if header.Size > domain.MaxAttachmentBytes {
		attachmentTooLarge(w)
		return voiceAudioUpload{}, false
	}
	data, err := io.ReadAll(io.LimitReader(file, domain.MaxAttachmentBytes+1))
	if err != nil {
		internalError(w, r, err)
		return voiceAudioUpload{}, false
	}
	if len(data) == 0 {
		sendError(w, http.StatusBadRequest, "validation_error", "Голосовая запись пустая.", "audio")
		return voiceAudioUpload{}, false
	}
	if len(data) > domain.MaxAttachmentBytes {
		attachmentTooLarge(w)
		return voiceAudioUpload{}, false
	}

	partType, _, parseErr := mime.ParseMediaType(header.Header.Get("Content-Type"))
	if parseErr != nil {
		partType = strings.ToLower(strings.TrimSpace(header.Header.Get("Content-Type")))
	}
	if partType == "" || partType == "application/octet-stream" {
		partType = voiceTypeFromFilename(header.Filename)
	}
	if !voiceAudioMIMEAllowed(partType) {
		sendError(w, http.StatusUnsupportedMediaType, "invalid_audio", "Поддерживаются аудиозаписи WebM, MP4, M4A, OGG, MP3, WAV и FLAC.", "audio")
		return voiceAudioUpload{}, false
	}
	if _, err := intake.ValidateAudioContainer(data, partType); err != nil {
		sendError(w, http.StatusBadRequest, "validation_error", "Содержимое файла не соответствует формату аудиозаписи.", "audio")
		return voiceAudioUpload{}, false
	}

	consentKey := strings.TrimSpace(r.PostForm.Get("consentKey"))
	if a.intake == nil || !a.intake.CanTranscribe() {
		sendError(w, http.StatusServiceUnavailable, "voice_unavailable", "Голосовой ввод не подключён на сервере.", "")
		return voiceAudioUpload{}, false
	}
	_, expected := a.intake.VoiceDisclosure()
	external := expected != ""
	if external && consentKey != expected {
		sendError(w, http.StatusConflict, "voice_consent_required", "Подтвердите согласие на отправку записи во внешний сервис распознавания речи.", "")
		return voiceAudioUpload{}, false
	}
	return voiceAudioUpload{data: data, mediaType: partType, consent: consentKey, external: external}, true
}

func (a *aiAPI) transcribeVoiceUpload(w http.ResponseWriter, r *http.Request, upload voiceAudioUpload) (string, bool) {
	var (
		text string
		err  error
	)
	if upload.external {
		text, err = a.intake.TranscribeExternalVoice(r.Context(), upload.consent, upload.data, upload.mediaType, "", a.ai.RecordExternalMetric)
	} else {
		text, err = a.intake.TranscribeVoice(r.Context(), upload.data, upload.mediaType, "")
	}
	if err != nil {
		if r.Context().Err() != nil {
			return "", false
		}
		slog.Warn("voice transcription", "error", err)
		sendError(w, http.StatusServiceUnavailable, "voice_transcription_failed", "Не удалось распознать голос. Попробуйте ещё раз или введите текст.", "")
		return "", false
	}
	transcript, _ := normalizeVoiceTranscript(text, false)
	if transcript == "" {
		sendError(w, http.StatusUnprocessableEntity, "voice_no_speech", "Речь не распознана. Повторите запись или введите текст.", "")
		return "", false
	}
	return transcript, true
}

// normalizeVoiceTranscript trims, removes NUL bytes when accepted, and caps
// transcripts at the shared voice text limit. Typed JSON rejects invalid input
// with a user-facing message; STT output is sanitized instead.
func normalizeVoiceTranscript(raw string, strict bool) (string, string) {
	if strings.ContainsRune(raw, '\x00') {
		if strict {
			return "", "Текст содержит недопустимые символы."
		}
		raw = strings.ReplaceAll(raw, "\x00", "")
	}
	text := strings.TrimSpace(raw)
	if text == "" {
		if strict {
			return "", "Скажите или введите расход, например «заправка 3400 52 литра и мойка 900»."
		}
		return "", ""
	}
	if utf8.RuneCountInString(text) > maxVoiceTextRunes {
		if strict {
			return "", "Текст длиннее 1500 символов. Сократите его и попробуйте снова."
		}
		text = capVoiceRunes(text, maxVoiceTextRunes)
	}
	return text, ""
}

func voiceAudioMIMEAllowed(mediaType string) bool {
	switch mediaType {
	case "audio/webm", "audio/mp4", "audio/m4a", "audio/x-m4a", "audio/ogg", "application/ogg",
		"audio/mpeg", "audio/wav", "audio/x-wav", "audio/flac":
		return true
	default:
		return false
	}
}

func voiceTypeFromFilename(name string) string {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".webm":
		return "audio/webm"
	case ".mp4", ".m4a":
		return "audio/mp4"
	case ".ogg", ".oga":
		return "audio/ogg"
	case ".mp3":
		return "audio/mpeg"
	case ".wav":
		return "audio/wav"
	case ".flac":
		return "audio/flac"
	default:
		return ""
	}
}

func enrichVoiceDrafts(items []intake.BatchExpenseDraft, latestOdometer int64) []intake.BatchExpenseDraft {
	result := make([]intake.BatchExpenseDraft, len(items))
	copy(result, items)
	if latestOdometer <= 0 {
		return result
	}
	for i := range result {
		item := &result[i]
		if item.OdometerKm == nil || *item.OdometerKm >= latestOdometer {
			continue
		}
		exists := false
		for _, warning := range item.Warnings {
			if warning == voiceOdometerWarningText {
				exists = true
				break
			}
		}
		if !exists {
			item.Warnings = append(item.Warnings, voiceOdometerWarningText)
		}
	}
	return result
}

func sendVoiceParse(w http.ResponseWriter, transcript, parser string, drafts []intake.BatchExpenseDraft, warnings []string) {
	items := make([]voiceParsedExpenseDraft, 0, len(drafts))
	for _, draft := range drafts {
		items = append(items, voiceParsedExpenseDraft{
			Category:      draft.Category,
			AmountKopecks: draft.AmountKopecks,
			LitersML:      draft.LitersML,
			OdometerKm:    draft.OdometerKm,
			FullTank:      draft.FullTank,
			Date:          draft.Date,
			Comment:       draft.Comment,
			Warnings:      draft.Warnings,
		})
	}
	if warnings == nil {
		warnings = []string{}
	}
	sendJSON(w, http.StatusOK, voiceParseResponse{
		Transcript: transcript,
		Parser:     parser,
		Items:      items,
		Warnings:   warnings,
	})
}

func capVoiceRunes(value string, limit int) string {
	if utf8.RuneCountInString(value) <= limit {
		return value
	}
	return string([]rune(value)[:limit])
}
