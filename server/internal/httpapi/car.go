package httpapi

import (
	"bufio"
	"context"
	"crypto/rand"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"checkin/server/internal/domain"
	"checkin/server/internal/uploads"
)

const studioPhotoPrefix = "car-studio-"

func isStudioPhoto(path string) bool {
	return strings.HasPrefix(filepath.Base(path), studioPhotoPrefix)
}

type carResponse struct {
	domain.Car
	PilotEnabled     bool    `json:"pilotEnabled,omitempty"`
	StudioCover      bool    `json:"studioCover,omitempty"`
	PhotoURL         *string `json:"photoUrl"`
	PhotoPreviewURL  *string `json:"photoPreviewUrl"`
	CoverURL         string  `json:"coverUrl"`
	CoverShareURL    string  `json:"coverShareUrl"`
	AccessRole       string  `json:"accessRole,omitempty"`
	OwnerDisplayName string  `json:"ownerDisplayName,omitempty"`
	WritesAllowed    bool    `json:"writesAllowed"`
}

func (a *garageAPI) car(w http.ResponseWriter, r *http.Request) {
	car, err := carRequest(r).garage.Car(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, a.carJSON(r.Context(), car))
}

func (a *garageAPI) updateCar(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Name           *string               `json:"name"`
		Spec           *string               `json:"spec"`
		Plate          *string               `json:"plate"`
		PhotoFocalY    *int64                `json:"photoFocalY"`
		PhotoStyle     *domain.PhotoStyle    `json:"photoStyle"`
		CoverCatalogID nullableField[string] `json:"coverCatalogId"`
		StudioLights   *[]domain.StudioLight `json:"studioLights"`
	}
	if !decodeJSON(w, r, &input, "coverCatalogId") {
		return
	}
	if input.Name != nil {
		*input.Name = strings.TrimSpace(*input.Name)
	}
	var explicit *string
	if input.CoverCatalogID.Set {
		if input.CoverCatalogID.Value == nil {
			empty := ""
			explicit = &empty
		} else {
			trimmed := strings.TrimSpace(*input.CoverCatalogID.Value)
			explicit = &trimmed
		}
	}
	var lights *[]domain.StudioLight
	if input.StudioLights != nil {
		sanitized := sanitizeStudioLights(*input.StudioLights)
		if len(*input.StudioLights) > 0 && len(sanitized) != len(*input.StudioLights) {
			sendError(w, http.StatusBadRequest, "invalid_studio_lights", "Некорректные координаты подсветки фар.", "studioLights")
			return
		}
		lights = &sanitized
	}
	car, err := carRequest(r).garage.UpdateCarWithLights(r.Context(), explicit, lights, func(car *domain.Car) error {
		applyValue(&car.Name, input.Name)
		applyValue(&car.Spec, input.Spec)
		applyValue(&car.Plate, input.Plate)
		applyValue(&car.PhotoFocalY, input.PhotoFocalY)
		applyValue(&car.PhotoStyle, input.PhotoStyle)
		return domain.ValidateCar(*car)
	})
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, a.carJSON(r.Context(), car))
}

const maxPhotoSize = 8 << 20

func (a *garageAPI) uploadPhoto(w http.ResponseWriter, r *http.Request) { // Limit the request as well as the file, leaving room for multipart headers.
	r.Body = http.MaxBytesReader(w, r.Body, maxPhotoSize+(64<<10))
	if err := r.ParseMultipartForm(maxPhotoSize); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			photoTooLarge(w)
		} else {
			sendError(w, http.StatusBadRequest, "invalid_photo", "Передайте фотографию в поле file.", "file")
		}
		return
	}
	defer r.MultipartForm.RemoveAll()
	file, header, err := r.FormFile("file")
	if err != nil {
		sendError(w, http.StatusBadRequest, "invalid_photo", "Добавьте файл фотографии.", "file")
		return
	}
	defer file.Close()
	if header.Size > maxPhotoSize {
		photoTooLarge(w)
		return
	}

	reader := bufio.NewReader(file)
	sample, err := reader.Peek(512)
	if err != nil && !errors.Is(err, io.EOF) {
		internalError(w, r, err)
		return
	}
	contentType := http.DetectContentType(sample)
	switch contentType {
	case "image/jpeg", "image/png", "image/webp":
	default:
		sendError(w, http.StatusUnsupportedMediaType, "invalid_photo", "Выберите фотографию в формате JPEG, PNG или WebP.", "file")
		return
	}

	// Generate the view copy before replacing the current cover. ReadAt
	// leaves the buffered upload untouched for writing the original.
	preview, err := makeImagePreview(r.Context(), file, maxPhotoSize)
	if err != nil {
		switch {
		case r.Context().Err() != nil:
			return
		case errors.Is(err, context.DeadlineExceeded):
			sendError(w, http.StatusServiceUnavailable, "preview_busy", "Не удалось подготовить фото вовремя. Попробуйте ещё раз.", "file")
		default:
			sendError(w, http.StatusUnprocessableEntity, "preview_unavailable", "Не удалось подготовить фото. Выберите другое изображение или уменьшите его разрешение.", "file")
		}
		return
	}
	scope := carRequest(r)
	name := carUploadPath(scope.CarScope, "car-"+rand.Text())
	if _, err = a.media.put(name, reader, maxPhotoSize); err != nil {
		internalError(w, r, err)
		return
	}

	var car domain.Car
	err = a.media.applyPhoto(scope.CarScope, &name, &preview, func() (*string, bool, error) {
		updated, previous, err := scope.garage.ReplacePhoto(r.Context(), &name, &contentType)
		car = updated
		return previous, err == nil, err
	})
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, a.carJSON(r.Context(), car))
}

func photoTooLarge(w http.ResponseWriter) {
	sendError(w, http.StatusRequestEntityTooLarge, "photo_too_large", "Максимальный размер фотографии — 8 МБ.", "file")
}

func (a *garageAPI) photo(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	scope := carRequest(r)
	download := r.URL.Query().Get("download") == "1"
	snap, err := a.media.readCarPhoto(r.Context(), scope.CarScope, scope.garage, !download)
	if errors.Is(err, os.ErrInvalid) || errors.Is(err, os.ErrNotExist) || (err == nil && snap.File == nil) {
		sendError(w, http.StatusNotFound, "not_found", "Фотография автомобиля не добавлена.", "")
		return
	}
	if err != nil {
		handleError(w, r, err)
		return
	}
	defer snap.File.Close()
	if download {
		mediaType := ""
		if snap.ContentType != nil {
			mediaType = *snap.ContentType
		}
		serveOriginal(w, r, snap.File, *snap.StoredPath, "car"+uploads.ExtensionForContentType(mediaType), mediaType)
		return
	}
	image, err := snap.Preview.render(r.Context(), snap.File)
	serveImagePreview(w, r, *snap.StoredPath, image, err)
}

func (a *garageAPI) deletePhoto(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	var car domain.Car
	err := a.media.applyPhoto(scope.CarScope, nil, nil, func() (*string, bool, error) {
		updated, previous, err := scope.garage.ReplacePhoto(r.Context(), nil, nil)
		car = updated
		return previous, err == nil, err
	})
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, a.carJSON(r.Context(), car))
}

func (a *garageAPI) readings(w http.ResponseWriter, r *http.Request) {
	items, err := carRequest(r).garage.Readings(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, itemList[domain.Reading]{items})
}

func (a *garageAPI) createReading(w http.ResponseWriter, r *http.Request) {
	key, ok := requestIdempotencyKey(w, r)
	if !ok {
		return
	}
	input := struct {
		OdometerKm   int64   `json:"odometerKm"`
		RecordedDate *string `json:"recordedDate"`
	}{}
	if !decodeJSON(w, r, &input) {
		return
	}
	date := domain.Today()
	if input.RecordedDate != nil {
		date = *input.RecordedDate
	}
	if err := domain.ValidateReading(input.OdometerKm, date); err != nil {
		handleError(w, r, err)
		return
	}
	digest := requestDigest(struct {
		OdometerKm   int64   `json:"odometerKm"`
		RecordedDate *string `json:"recordedDate"`
	}{input.OdometerKm, input.RecordedDate})
	repo := carRequest(r).garage
	reading, created, err := repo.CreateReadingIdempotent(r.Context(), input.OdometerKm, date, key, digest)
	if err != nil {
		handleError(w, r, err)
		return
	}
	car, err := repo.Car(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, creationStatus(created), struct {
		Reading domain.Reading `json:"reading"`
		Car     carResponse    `json:"car"`
	}{reading, a.carJSON(r.Context(), car)})
}
