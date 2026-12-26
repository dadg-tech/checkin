package httpapi

import (
	"errors"
	"io"
	"mime/multipart"
	"net/http"

	"checkin/server/internal/ai"
	"checkin/server/internal/domain"
)

func (a *aiAPI) registerVisionAI(registerCar func(string, ...route)) {
	registerCar("/estimates/recognize-vision", route{"POST", a.recognizeEstimateVision})
	registerCar("/odometer/recognize-vision", route{"POST", a.recognizeOdometerVision})
}

func (a *aiAPI) recognizeEstimateVision(w http.ResponseWriter, r *http.Request) {
	a.withVisionPhoto(w, r, true, func(photo multipart.File) {
		result, id, err := a.ai.ParseEstimateImage(r.Context(), aiScope(r), ai.EstimateImageInput{
			Photo: photo, Operations: domain.Operations(),
		})
		if err != nil {
			sendVisionAIError(w, err)
			return
		}
		sendJSON(w, http.StatusOK, estimateDraft{
			Parser: "ai", AIItems: result.Items, AIDate: result.Date, AIOdometerKm: result.OdometerKm,
			AITotalKopecks: result.TotalKopecks, AIWarnings: result.Warnings, AIMetricID: id,
		})
	})
}

func (a *aiAPI) recognizeOdometerVision(w http.ResponseWriter, r *http.Request) {
	a.withVisionPhoto(w, r, false, func(photo multipart.File) {
		result, _, err := a.ai.ParseOdometerImage(r.Context(), aiScope(r), ai.OdometerImageInput{Photo: photo})
		if err != nil {
			sendVisionAIError(w, err)
			return
		}
		car, err := carRequest(r).aiCar.Car(r.Context())
		if err != nil {
			handleError(w, r, err)
			return
		}
		if result.Kilometers() < car.OdometerKm {
			result.Warning = "Пробег меньше последнего записанного"
		}
		sendJSON(w, http.StatusOK, result)
	})
}

func (a *aiAPI) withVisionPhoto(w http.ResponseWriter, r *http.Request, ownerOnly bool, recognize func(multipart.File)) {
	if !a.requireDocumentAIClub(w, r, ownerOnly) {
		return
	}
	if !a.ai.HasVision() {
		sendError(w, http.StatusServiceUnavailable, "ai_disabled", "Распознавание фото через ИИ не подключено.", "")
		return
	}
	if !a.takeRecognitionSlot() {
		sendDocumentAIError(w, ai.ErrBusy, "")
		return
	}
	defer func() { <-a.recognitionSlots }()

	r.Body = http.MaxBytesReader(w, r.Body, ai.MaxVisionPhotoBytes+(64<<10))
	if err := r.ParseMultipartForm(1 << 20); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			visionPhotoTooLarge(w)
		} else {
			sendError(w, http.StatusBadRequest, "validation_error", "Передайте фотографию в поле file.", "file")
		}
		return
	}
	defer r.MultipartForm.RemoveAll()

	if consent := r.PostForm.Get("consent"); consent != "1" && consent != "true" {
		sendError(w, http.StatusBadRequest, "validation_error", "Подтвердите отправку фотографии провайдеру ИИ.", "consent")
		return
	}
	photo, header, err := r.FormFile("file")
	if err != nil {
		sendError(w, http.StatusBadRequest, "validation_error", "Добавьте фотографию.", "file")
		return
	}
	defer photo.Close()
	if header.Size > ai.MaxVisionPhotoBytes {
		visionPhotoTooLarge(w)
		return
	}
	var sample [512]byte
	n, err := photo.ReadAt(sample[:], 0)
	if err != nil && !errors.Is(err, io.EOF) {
		internalError(w, r, err)
		return
	}
	switch http.DetectContentType(sample[:n]) {
	case "image/jpeg", "image/png", "image/webp":
		recognize(photo)
	default:
		sendVisionAIError(w, ai.ErrVisionPhoto)
	}
}

func visionPhotoTooLarge(w http.ResponseWriter) {
	sendError(w, http.StatusRequestEntityTooLarge, "photo_too_large", "Максимальный размер фотографии — 8 МБ.", "file")
}

func sendVisionAIError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, ai.ErrVisionPhoto):
		sendError(w, http.StatusUnsupportedMediaType, "invalid_photo", "Выберите читаемую фотографию в формате JPEG, PNG или WebP.", "file")
	case errors.Is(err, ai.ErrQuotaExceeded), errors.Is(err, ai.ErrBusy), errors.Is(err, ai.ErrRateLimited):
		sendDocumentAIError(w, err, "")
	default:
		sendError(w, http.StatusBadGateway, "ai_unavailable", "ИИ не смог распознать фотографию. Повторите позже.", "")
	}
}
