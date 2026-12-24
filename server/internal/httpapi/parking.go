package httpapi

import (
	"bytes"
	"crypto/rand"
	"errors"
	"fmt"
	"mime"
	"net/http"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/photopreview"
	"checkin/server/internal/store"
	"checkin/server/internal/uploads"
)

func parkingJSON(p domain.ParkingSession) domain.ParkingSession {
	if p.HasPhoto {
		p.PhotoURL = fmt.Sprintf("%s/parking/%d/photo", carURL(p.CarID), p.ID)
	}
	return p
}

func (a *garageAPI) parking(w http.ResponseWriter, r *http.Request) {
	p, err := carRequest(r).garage.ActiveParking(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	if p != nil {
		*p = parkingJSON(*p)
	}
	sendJSON(w, http.StatusOK, struct {
		Active *domain.ParkingSession `json:"active"`
	}{p})
}

func (a *garageAPI) parseParkingMultipart(w http.ResponseWriter, r *http.Request) bool {
	r.Body = http.MaxBytesReader(w, r.Body, domain.MaxParkingPhotoBytes+(128<<10))
	if err := r.ParseMultipartForm(domain.MaxParkingPhotoBytes); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			attachmentTooLarge(w)
		} else {
			sendError(w, http.StatusBadRequest, "invalid_attachment", "Передайте фото в поле file.", "file")
		}
		return false
	}
	return true
}

func (a *garageAPI) saveParkingPhoto(w http.ResponseWriter, r *http.Request, required bool) (*store.ParkingPhotoFile, bool) {
	files := r.MultipartForm.File["file"]
	if !required && len(r.MultipartForm.File) == 0 {
		return nil, true
	}
	if len(r.MultipartForm.File) != 1 || len(files) != 1 {
		sendError(w, http.StatusBadRequest, "invalid_attachment", "Приложите одно фото в поле file.", "file")
		return nil, false
	}
	if files[0].Size > domain.MaxParkingPhotoBytes {
		attachmentTooLarge(w)
		return nil, false
	}
	src, err := files[0].Open()
	if err != nil {
		internalError(w, r, err)
		return nil, false
	}
	defer src.Close()
	data, contentType, err := photopreview.PrepareParkingPhoto(r.Context(), src)
	if err != nil {
		if errors.Is(err, uploads.ErrTooLarge) {
			attachmentTooLarge(w)
		} else {
			sendError(w, http.StatusUnsupportedMediaType, "invalid_attachment", "Приложите корректное фото JPEG, PNG или WebP.", "file")
		}
		return nil, false
	}
	path := carUploadPath(carRequest(r).CarScope, "parking/"+rand.Text()+uploads.ExtensionForContentType(contentType))
	size, err := a.media.put(path, bytes.NewReader(data), domain.MaxParkingPhotoBytes)
	if err != nil {
		internalError(w, r, err)
		return nil, false
	}
	return &store.ParkingPhotoFile{Path: path, MIME: contentType, Size: size}, true
}

func (a *garageAPI) startParking(w http.ResponseWriter, r *http.Request) {
	var in domain.StartParkingInput
	var photo *store.ParkingPhotoFile
	nullable := []string{"latitude", "longitude", "durationMinutes", "hourlyRateKopecks"}
	mediaType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if mediaType == "multipart/form-data" {
		if !a.parseParkingMultipart(w, r) {
			return
		}
		defer r.MultipartForm.RemoveAll()
		payload := r.MultipartForm.Value["payload"]
		if len(payload) != 1 {
			sendError(w, http.StatusBadRequest, "invalid_json", "Передайте данные парковки в поле payload.", "payload")
			return
		}
		if len(payload[0]) > maxJSONBodyBytes {
			sendError(w, http.StatusRequestEntityTooLarge, "body_too_large", "Данные парковки слишком большие.", "payload")
			return
		}
		if !decodeJSONReader(w, strings.NewReader(payload[0]), &in, nullable...) {
			return
		}
		var ok bool
		photo, ok = a.saveParkingPhoto(w, r, false)
		if !ok {
			return
		}
	} else if !decodeJSON(w, r, &in, nullable...) {
		return
	}
	scope := carRequest(r)
	p, old, err := scope.garage.StartParking(r.Context(), in, photo, time.Now())
	if err != nil {
		if photo != nil {
			a.media.removeFiles(scope.CarScope, []string{photo.Path})
		}
		handleError(w, r, err)
		return
	}
	a.media.removeFiles(scope.CarScope, []string{old})
	sendJSON(w, http.StatusCreated, parkingJSON(p))
}

func (a *garageAPI) updateParking(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	var request struct {
		domain.UpdateParkingInput
		Latitude   nullableField[float64] `json:"latitude"`
		Longitude  nullableField[float64] `json:"longitude"`
		HourlyRate nullableField[int64]   `json:"hourlyRateKopecks"`
	}
	if !decodeJSON(w, r, &request, "latitude", "longitude", "hourlyRateKopecks", "durationMinutes", "extendMinutes") {
		return
	}
	if request.Latitude.Set != request.Longitude.Set || (request.Latitude.Value == nil) != (request.Longitude.Value == nil) {
		handleError(w, r, &domain.ValidationError{Field: "latitude", Message: "Укажите широту и долготу вместе."})
		return
	}
	in := request.UpdateParkingInput
	in.Latitude, in.Longitude = request.Latitude.Value, request.Longitude.Value
	in.ClearLocation = request.Latitude.Set && in.Latitude == nil
	in.HourlyRateKopecks = request.HourlyRate.Value
	in.ClearHourlyRate = request.HourlyRate.Set && in.HourlyRateKopecks == nil
	p, err := carRequest(r).garage.UpdateParking(r.Context(), id, in, time.Now())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, parkingJSON(p))
}

func (a *garageAPI) setParkingPhoto(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok || !a.parseParkingMultipart(w, r) {
		return
	}
	defer r.MultipartForm.RemoveAll()
	photo, ok := a.saveParkingPhoto(w, r, true)
	if !ok {
		return
	}
	scope := carRequest(r)
	p, old, err := scope.garage.SetParkingPhoto(r.Context(), id, *photo, time.Now())
	if err != nil {
		a.media.removeFiles(scope.CarScope, []string{photo.Path})
		handleError(w, r, err)
		return
	}
	a.media.removeFiles(scope.CarScope, []string{old})
	sendJSON(w, http.StatusOK, parkingJSON(p))
}

func (a *garageAPI) parkingPhoto(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	scope := carRequest(r)
	photo, err := scope.garage.ParkingPhotoFile(r.Context(), id)
	if err != nil {
		handleError(w, r, err)
		return
	}
	if !strings.HasPrefix(photo.Path, carUploadPath(scope.CarScope, "parking")+"/") {
		handleError(w, r, store.ErrNotFound)
		return
	}
	file, err := a.media.Open(photo.Path)
	if err != nil {
		handleError(w, r, store.ErrNotFound)
		return
	}
	defer file.Close()
	if r.URL.Query().Get("download") == "1" {
		serveOriginal(w, r, file, photo.Path, "parking"+uploads.ExtensionForContentType(photo.MIME), photo.MIME)
		return
	}
	preview, err := photopreview.Make(r.Context(), file, domain.MaxParkingPhotoBytes)
	serveImagePreview(w, r, photo.Path, imagePreview{data: preview.Data, contentType: preview.ContentType}, err)
}

func (a *garageAPI) finishParking(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	p, err := carRequest(r).garage.FinishParking(r.Context(), id, time.Now())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, parkingJSON(p))
}

func (a *garageAPI) recordParkingExpense(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	key, ok := requestIdempotencyKey(w, r)
	if !ok {
		return
	}
	var in domain.RecordParkingExpenseInput
	if !decodeJSON(w, r, &in) {
		return
	}
	p, e, created, err := carRequest(r).garage.SaveParkingExpense(r.Context(), id, in, key, time.Now())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, creationStatus(created), struct {
		Session domain.ParkingSession `json:"session"`
		Expense domain.Expense        `json:"expense"`
	}{parkingJSON(p), e})
}
