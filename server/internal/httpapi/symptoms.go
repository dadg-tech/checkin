package httpapi

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strconv"
	"strings"

	"checkin/server/internal/domain"
	"checkin/server/internal/photopreview"
	"checkin/server/internal/store"
	"checkin/server/internal/uploads"
)

type symptomMediaStore interface {
	UpdateSymptom(ctx context.Context, id int64, patch store.SymptomPatch) (domain.Symptom, error)
	DeleteSymptomMedia(ctx context.Context, id int64) ([]string, error)
	SymptomAttachments(ctx context.Context, symptomID int64) ([]domain.SymptomAttachment, error)
	SymptomAttachmentsForCar(ctx context.Context) ([]domain.SymptomAttachment, error)
	SymptomAttachment(ctx context.Context, symptomID, id int64) (domain.SymptomAttachment, error)
	CreateSymptomAttachment(ctx context.Context, item domain.SymptomAttachment) (domain.SymptomAttachment, error)
	DeleteSymptomAttachment(ctx context.Context, symptomID, id int64) (string, error)
	MechanicBriefCosts(ctx context.Context) (int64, int64, error)
	MechanicBriefPrivateNotes(ctx context.Context) ([]domain.SymptomPrivateNote, error)
}

type symptomResponse struct {
	domain.Symptom
	FileURL string `json:"fileUrl,omitempty"`
}

func symptomJSON(carID domain.CarID, entry domain.Symptom) symptomResponse {
	result := symptomResponse{Symptom: entry}
	if entry.FilePath != "" {
		result.FileURL = fmt.Sprintf("%s/symptoms/%d/file", carURL(carID), entry.ID)
	}
	return result
}

type symptomAttachmentResponse struct {
	domain.SymptomAttachment
	FileURL string `json:"fileUrl"`
}

func symptomAttachmentJSON(carID domain.CarID, item domain.SymptomAttachment) symptomAttachmentResponse {
	return symptomAttachmentResponse{
		SymptomAttachment: item,
		FileURL:           fmt.Sprintf("%s/symptoms/%d/attachments/%d/file", carURL(carID), item.SymptomID, item.ID),
	}
}

func (a *garageAPI) symptoms(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	entries, err := scope.garage.Symptoms(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	items := make([]symptomResponse, 0, len(entries))
	for _, entry := range entries {
		items = append(items, symptomJSON(scope.CarID, entry))
	}
	sendJSON(w, http.StatusOK, itemList[symptomResponse]{items})
}

func parseAmbientTemp(raw string) (*int, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	value, err := strconv.Atoi(raw)
	if err != nil {
		return nil, &domain.ValidationError{Field: "ambientTempC", Message: "Укажите целую температуру воздуха."}
	}
	return &value, nil
}

func parseDrivingConditions(values []string) ([]domain.DrivingCondition, error) {
	out := make([]domain.DrivingCondition, 0)
	seen := make(map[domain.DrivingCondition]bool)
	add := func(raw string) error {
		raw = strings.TrimSpace(raw)
		if raw == "" {
			return nil
		}
		condition := domain.DrivingCondition(raw)
		if !condition.Valid() {
			return &domain.ValidationError{Field: "drivingConditions", Message: "Выберите допустимые условия движения."}
		}
		if !seen[condition] {
			seen[condition] = true
			out = append(out, condition)
		}
		return nil
	}
	for _, raw := range values {
		raw = strings.TrimSpace(raw)
		if raw == "" {
			continue
		}
		if strings.HasPrefix(raw, "[") {
			var list []string
			if err := json.Unmarshal([]byte(raw), &list); err != nil {
				return nil, &domain.ValidationError{Field: "drivingConditions", Message: "Передайте список условий движения."}
			}
			for _, item := range list {
				if err := add(item); err != nil {
					return nil, err
				}
			}
			continue
		}
		for _, item := range strings.Split(raw, ",") {
			if err := add(item); err != nil {
				return nil, err
			}
		}
	}
	return out, nil
}

func (a *garageAPI) createSymptom(w http.ResponseWriter, r *http.Request) {
	key, ok := requiredIdempotencyKey(w, r)
	if !ok {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, domain.MaxAttachmentBytes+(64<<10))
	if err := r.ParseMultipartForm(domain.MaxAttachmentBytes); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			attachmentTooLarge(w)
		} else {
			sendError(w, http.StatusBadRequest, "invalid_attachment", "Передайте заметку и, если есть, запись.", "file")
		}
		return
	}
	defer r.MultipartForm.RemoveAll()
	entry := domain.Symptom{Note: r.PostForm.Get("note"), Date: domain.Today()}
	var providedDate *string
	if rawDate := r.PostForm.Get("date"); strings.TrimSpace(rawDate) != "" {
		value := rawDate
		providedDate = &value
		entry.Date = rawDate
	}
	var providedOdometer *int64
	if rawOdometer := strings.TrimSpace(r.PostForm.Get("odometerKm")); rawOdometer != "" {
		km, err := strconv.ParseInt(rawOdometer, 10, 64)
		if err != nil {
			handleError(w, r, &domain.ValidationError{Field: "odometerKm", Message: "Укажите целый пробег."})
			return
		}
		providedOdometer = &km
		entry.OdometerKm = &km
	}
	ambient, err := parseAmbientTemp(r.PostForm.Get("ambientTempC"))
	if err != nil {
		handleError(w, r, err)
		return
	}
	entry.AmbientTempC = ambient
	conditionValues := append([]string{}, r.PostForm["drivingConditions"]...)
	conditionValues = append(conditionValues, r.PostForm["drivingConditionsJson"]...)
	entry.DrivingConditions, err = parseDrivingConditions(conditionValues)
	if err != nil {
		handleError(w, r, err)
		return
	}
	if err := domain.ValidateSymptom(entry); err != nil {
		handleError(w, r, err)
		return
	}
	files := r.MultipartForm.File["file"]
	if len(r.MultipartForm.File) > 0 && (len(r.MultipartForm.File) != 1 || len(files) != 1) {
		sendError(w, http.StatusBadRequest, "invalid_attachment", "Приложите одну запись в поле file.", "file")
		return
	}
	scope := carRequest(r)
	var size int64
	var inputContentType string
	if len(files) == 1 {
		header := files[0]
		if header.Size > domain.MaxAttachmentBytes {
			attachmentTooLarge(w)
			return
		}
		file, err := header.Open()
		if err != nil {
			internalError(w, r, err)
			return
		}
		defer file.Close()
		reader := bufio.NewReader(file)
		sample, err := reader.Peek(512)
		if err != nil && !errors.Is(err, io.EOF) {
			internalError(w, r, err)
			return
		}
		video := strings.HasPrefix(header.Header.Get("Content-Type"), "video/") || strings.HasSuffix(strings.ToLower(header.Filename), ".mp4")
		contentType, ext := domain.SymptomMediaType(sample, video)
		if contentType == "" {
			sendError(w, http.StatusUnsupportedMediaType, "invalid_attachment", "Поддерживаются фото JPEG, PNG, WebP, а также OGG, MP3, WAV, M4A и MP4.", "file")
			return
		}
		inputContentType = contentType
		hash := sha256.New()
		var src io.Reader = io.TeeReader(reader, hash)
		if isPreviewImage(contentType) {
			data, err := io.ReadAll(src)
			if err != nil {
				internalError(w, r, err)
				return
			}
			data, contentType, err = photopreview.StripMetadata(r.Context(), data, contentType)
			if err != nil {
				sendError(w, http.StatusUnprocessableEntity, "invalid_attachment", "Не удалось обработать изображение.", "file")
				return
			}
			ext = uploads.ExtensionForContentType(contentType)
			src = bytes.NewReader(data)
		}
		entry.ContentType = contentType
		entry.FilePath = carUploadPath(scope.CarScope, "symptoms/"+rand.Text()+ext)
		size, err = a.media.put(entry.FilePath, src, domain.MaxAttachmentBytes)
		if err != nil {
			if errors.Is(err, uploads.ErrTooLarge) {
				attachmentTooLarge(w)
			} else {
				internalError(w, r, err)
			}
			return
		}
		entry.FileDigest = hash.Sum(nil)
	}
	zones := make([]domain.ServiceZone, 0, len(r.PostForm["zone"]))
	for _, zone := range r.PostForm["zone"] {
		zones = append(zones, domain.ServiceZone(zone))
	}
	fingerprintEntry := entry
	fingerprintEntry.ContentType = inputContentType
	digest := symptomRequestDigest(fingerprintEntry, providedDate, providedOdometer, zones)
	saved, created, err := scope.garage.CreateSymptomWithReceipt(r.Context(), entry, key, digest, size, zones...)
	if !created {
		a.media.removeFiles(carRequest(r).CarScope, []string{entry.FilePath})
	}
	if errors.Is(err, store.ErrIdempotencyConflict) {
		sendError(w, http.StatusConflict, "symptom_already_saved", "Предыдущая запись уже сохранена. Вернитесь в дневник и проверьте её.", "Idempotency-Key")
		return
	}
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, creationStatus(created), symptomJSON(scope.CarID, saved))
}

type symptomRequestFingerprint struct {
	Note              string   `json:"note"`
	Date              *string  `json:"date"`
	OdometerKm        *int64   `json:"odometerKm,omitempty"`
	AmbientTempC      *int     `json:"ambientTempC,omitempty"`
	DrivingConditions []string `json:"drivingConditions,omitempty"`
	Zones             []string `json:"zones"`
	FileDigest        []byte   `json:"fileDigest"`
}

type legacySymptomRequestFingerprint struct {
	Note       string   `json:"note"`
	Date       *string  `json:"date"`
	OdometerKm *int64   `json:"odometerKm"`
	Zones      []string `json:"zones"`
	FileDigest []byte   `json:"fileDigest"`
}

func symptomRequestDigest(entry domain.Symptom, providedDate *string, providedOdometer *int64, zones []domain.ServiceZone) [32]byte {
	sortedZones := make([]string, len(zones))
	for i, zone := range zones {
		sortedZones[i] = string(zone)
	}
	sort.Strings(sortedZones)
	conditions := make([]string, len(entry.DrivingConditions))
	for i, condition := range entry.DrivingConditions {
		conditions[i] = string(condition)
	}
	sort.Strings(conditions)
	note := strings.TrimSpace(entry.Note)
	// Requests that omit the new optional context keep the exact pre-004
	// fingerprint layout, including the explicit null odometer.
	if entry.AmbientTempC == nil && len(conditions) == 0 {
		return requestDigest(legacySymptomRequestFingerprint{
			Note:       note,
			Date:       providedDate,
			OdometerKm: providedOdometer,
			Zones:      sortedZones,
			FileDigest: entry.FileDigest,
		})
	}
	return requestDigest(symptomRequestFingerprint{
		Note:              note,
		Date:              providedDate,
		OdometerKm:        providedOdometer,
		AmbientTempC:      entry.AmbientTempC,
		DrivingConditions: conditions,
		Zones:             sortedZones,
		FileDigest:        entry.FileDigest,
	})
}

type updateSymptomRequest struct {
	Note              *string         `json:"note"`
	Date              *string         `json:"date"`
	OdometerKm        json.RawMessage `json:"odometerKm"`
	AmbientTempC      json.RawMessage `json:"ambientTempC"`
	DrivingConditions json.RawMessage `json:"drivingConditions"`
}

func (a *garageAPI) updateSymptom(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	var patch updateSymptomRequest
	if !decodeJSON(w, r, &patch, "odometerKm", "ambientTempC", "drivingConditions") {
		return
	}
	scope := carRequest(r)
	apply := store.SymptomPatch{Note: patch.Note, Date: patch.Date}
	if patch.OdometerKm != nil {
		apply.SetOdometerKm = true
		if strings.TrimSpace(string(patch.OdometerKm)) != "null" {
			var km int64
			if err := json.Unmarshal(patch.OdometerKm, &km); err != nil {
				handleError(w, r, &domain.ValidationError{Field: "odometerKm", Message: "Укажите целый пробег."})
				return
			}
			apply.OdometerKm = &km
		}
	}
	if patch.AmbientTempC != nil {
		apply.SetAmbientTempC = true
		if strings.TrimSpace(string(patch.AmbientTempC)) != "null" {
			var temp int
			if err := json.Unmarshal(patch.AmbientTempC, &temp); err != nil {
				handleError(w, r, &domain.ValidationError{Field: "ambientTempC", Message: "Укажите целую температуру воздуха."})
				return
			}
			apply.AmbientTempC = &temp
		}
	}
	if patch.DrivingConditions != nil {
		apply.SetDrivingConditions = true
		apply.DrivingConditions = []domain.DrivingCondition{}
		if strings.TrimSpace(string(patch.DrivingConditions)) != "null" {
			var values []string
			if err := json.Unmarshal(patch.DrivingConditions, &values); err != nil {
				handleError(w, r, &domain.ValidationError{Field: "drivingConditions", Message: "Передайте список условий движения."})
				return
			}
			conditions, err := parseDrivingConditions(values)
			if err != nil {
				handleError(w, r, err)
				return
			}
			apply.DrivingConditions = conditions
		}
	}
	repo := a.forSymptomMedia(scope.CarScope)
	saved, err := repo.UpdateSymptom(r.Context(), id, apply)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, symptomJSON(scope.CarID, saved))
}

func (a *garageAPI) deleteSymptom(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	scope := carRequest(r).CarScope
	paths, err := a.forSymptomMedia(scope).DeleteSymptomMedia(r.Context(), id)
	if err != nil {
		handleError(w, r, err)
		return
	}
	a.media.removeFiles(scope, paths)
	w.WriteHeader(http.StatusNoContent)
}
