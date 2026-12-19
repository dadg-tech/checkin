package httpapi

import (
	"bufio"
	"context"
	"crypto/rand"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"path"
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

func (a *API) carJSON(ctx context.Context, car domain.Car) carResponse {
	out := carResponse{Car: car, PilotEnabled: len(a.partners) > 0}
	var photoURL string
	if car.PhotoPath != nil && car.PhotoUpdatedAt != nil {
		photoURL = carURL(domain.CarID(car.ID)) + "/photo?v=" + url.QueryEscape(*car.PhotoUpdatedAt)
		out.StudioCover = isStudioPhoto(*car.PhotoPath)
		out.PhotoURL = &photoURL
		previewURL := photoURL + "&preview=1"
		out.PhotoPreviewURL = &previewURL
	}
	out.BodyCode, out.CoverCatalogID, out.CoverSource, out.CoverURL, out.CoverShareURL = presentCover(car, photoURL, a.assetsBase)
	if scope, ok := ctx.Value(carRequestKey{}).(carRequestScope); ok {
		out.AccessRole = scope.Role
		out.WritesAllowed = scope.WritesAllowed
		if scope.Role == string(domain.RoleEditor) {
			out.PilotEnabled = false
			out.OwnerDisplayName = scope.OwnerName
		}
	}
	return out
}

func (a *API) car(w http.ResponseWriter, r *http.Request) {
	car, err := carRequest(r).repo.Car(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, a.carJSON(r.Context(), car))
}

func (a *API) updateCar(w http.ResponseWriter, r *http.Request) {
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
	car, err := carRequest(r).repo.UpdateCarWithLights(r.Context(), explicit, lights, func(car *domain.Car) error {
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

func (a *API) uploadPhoto(w http.ResponseWriter, r *http.Request) {
	// Limit the request as well as the file, leaving room for multipart headers.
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
	name := carUploadPath(carRequest(r).CarScope, "car-"+rand.Text())
	if _, err = a.files.Put(name, reader, maxPhotoSize); err != nil {
		internalError(w, r, err)
		return
	}

	a.photoMu.Lock()
	car, previous, err := carRequest(r).repo.ReplacePhoto(r.Context(), &name, &contentType)
	if err != nil {
		a.removePhoto(carRequest(r).CarScope, &name)
	} else {
		a.removePhoto(carRequest(r).CarScope, previous)
		if len(preview.data) <= maxCachedPreviewBytes {
			// No reader can reserve the newly published path until photoMu is released.
			a.previews.reserve(name).image = preview
		}
	}
	a.photoMu.Unlock()
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, a.carJSON(r.Context(), car))
}

func photoTooLarge(w http.ResponseWriter) {
	sendError(w, http.StatusRequestEntityTooLarge, "photo_too_large", "Максимальный размер фотографии — 8 МБ.", "file")
}

func (a *API) photo(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	scope := carRequest(r)
	download := r.URL.Query().Get("download") == "1"
	a.photoMu.RLock()
	storedPath, contentType, err := scope.repo.Photo(r.Context())
	var file uploads.File
	if err == nil && storedPath != nil {
		file, err = a.openCarPhoto(scope.CarScope, *storedPath)
	}
	var preview *photoPreview
	if file != nil && !download {
		preview = a.previews.reserve(*storedPath)
	}
	a.photoMu.RUnlock()
	if errors.Is(err, os.ErrInvalid) || errors.Is(err, os.ErrNotExist) || (err == nil && file == nil) {
		sendError(w, http.StatusNotFound, "not_found", "Фотография автомобиля не добавлена.", "")
		return
	}
	if err != nil {
		handleError(w, r, err)
		return
	}
	defer file.Close()
	if download {
		mediaType := ""
		if contentType != nil {
			mediaType = *contentType
		}
		serveOriginal(w, r, file, *storedPath, "car"+uploads.ExtensionForContentType(mediaType), mediaType)
		return
	}
	image, err := preview.render(r.Context(), file)
	serveImagePreview(w, r, *storedPath, image, err)
}

func (a *API) openCarPhoto(scope domain.CarScope, storedPath string) (uploads.File, error) {
	dir, name := path.Split(storedPath)
	switch {
	case dir == carUploadPath(scope, "")+"/":
		return a.files.Open(storedPath)
	case dir == "" && (strings.HasPrefix(name, "car-") || name == "car.jpg"):
		return a.files.Open(storedPath)
	default:
		return nil, os.ErrNotExist
	}
}

func (a *API) deletePhoto(w http.ResponseWriter, r *http.Request) {
	a.photoMu.Lock()
	car, previous, err := carRequest(r).repo.ReplacePhoto(r.Context(), nil, nil)
	if err == nil {
		a.removePhoto(carRequest(r).CarScope, previous)
	}
	a.photoMu.Unlock()
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, a.carJSON(r.Context(), car))
}

func (a *API) removePhoto(scope domain.CarScope, name *string) {
	if name != nil {
		a.previews.forget(*name)
		a.removeUploadFiles(scope, []string{*name})
	}
}

func (a *API) readings(w http.ResponseWriter, r *http.Request) {
	items, err := carRequest(r).repo.Readings(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, itemList[domain.Reading]{items})
}

func (a *API) createReading(w http.ResponseWriter, r *http.Request) {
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
	repo := carRequest(r).repo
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
