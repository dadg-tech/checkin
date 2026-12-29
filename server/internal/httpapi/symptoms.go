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
	"mime"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/photopreview"
	"checkin/server/internal/store"
	"checkin/server/internal/symptomreport"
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

func symptomMediaRepo(r *http.Request) (symptomMediaStore, bool) {
	repo, ok := any(carRequest(r).garage).(symptomMediaStore)
	return repo, ok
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
	repo, ok := symptomMediaRepo(r)
	if !ok {
		internalError(w, r, errors.New("symptom repository is unavailable"))
		return
	}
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
	var paths []string
	if repo, ok := symptomMediaRepo(r); ok {
		var err error
		paths, err = repo.DeleteSymptomMedia(r.Context(), id)
		if err != nil {
			handleError(w, r, err)
			return
		}
	} else {
		file, err := carRequest(r).garage.DeleteSymptom(r.Context(), id)
		if err != nil {
			handleError(w, r, err)
			return
		}
		paths = []string{file}
	}
	a.media.removeFiles(carRequest(r).CarScope, paths)
	w.WriteHeader(http.StatusNoContent)
}

func (a *garageAPI) symptomFile(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	entry, err := carRequest(r).garage.Symptom(r.Context(), id)
	if err != nil {
		handleError(w, r, err)
		return
	}
	if entry.FilePath == "" {
		handleError(w, r, store.ErrNotFound)
		return
	}
	file, err := a.media.Open(entry.FilePath)
	if err != nil {
		handleError(w, r, store.ErrNotFound)
		return
	}
	defer file.Close()
	download := r.URL.Query().Get("download") == "1"
	if isPreviewImage(entry.ContentType) && !download {
		preview, err := photopreview.Make(r.Context(), file, domain.MaxAttachmentBytes)
		serveImagePreview(w, r, entry.FilePath, imagePreview{data: preview.Data, contentType: preview.ContentType}, err)
		return
	}
	if download {
		name := uploads.DisplayName("recording"+symptomExtForContentType(entry.ContentType), entry.ContentType)
		w.Header().Set("Content-Type", entry.ContentType)
		w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
		http.ServeContent(w, r, name, time.Time{}, file)
		return
	}
	w.Header().Set("Content-Type", entry.ContentType)
	w.Header().Set("Content-Disposition", "inline")
	http.ServeContent(w, r, "recording", time.Time{}, file)
}

func symptomExtForContentType(contentType string) string {
	if ext := uploads.ExtensionForContentType(contentType); ext != "" {
		return ext
	}
	switch contentType {
	case "audio/ogg":
		return ".ogg"
	case "audio/mpeg":
		return ".mp3"
	case "audio/wav":
		return ".wav"
	case "audio/mp4":
		return ".m4a"
	case "video/mp4":
		return ".mp4"
	default:
		return ""
	}
}

func attachmentID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("attachmentId"), 10, 64)
	if err != nil || id <= 0 {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите допустимый ID вложения.", "attachmentId")
		return 0, false
	}
	return id, true
}

func (a *garageAPI) symptomAttachments(w http.ResponseWriter, r *http.Request) {
	symptomID, ok := recordID(w, r)
	if !ok {
		return
	}
	repo, ok := symptomMediaRepo(r)
	if !ok {
		internalError(w, r, errors.New("symptom repository is unavailable"))
		return
	}
	items, err := repo.SymptomAttachments(r.Context(), symptomID)
	if err != nil {
		handleError(w, r, err)
		return
	}
	carID := carRequest(r).CarID
	resp := make([]symptomAttachmentResponse, 0, len(items))
	for _, item := range items {
		resp = append(resp, symptomAttachmentJSON(carID, item))
	}
	sendJSON(w, http.StatusOK, itemList[symptomAttachmentResponse]{resp})
}

func (a *garageAPI) uploadSymptomAttachment(w http.ResponseWriter, r *http.Request) {
	symptomID, ok := recordID(w, r)
	if !ok {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, domain.MaxAttachmentBytes+(64<<10))
	if err := r.ParseMultipartForm(domain.MaxAttachmentBytes); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			attachmentTooLarge(w)
		} else {
			sendError(w, http.StatusBadRequest, "invalid_attachment", "Передайте фото, аудио или видео в поле file.", "file")
		}
		return
	}
	defer r.MultipartForm.RemoveAll()
	files := r.MultipartForm.File["file"]
	if len(r.MultipartForm.File) != 1 || len(files) != 1 {
		sendError(w, http.StatusBadRequest, "invalid_attachment", "Приложите один файл в поле file.", "file")
		return
	}
	var durationSec *float64
	if raw := strings.TrimSpace(r.PostForm.Get("durationSec")); raw != "" {
		value, err := strconv.ParseFloat(raw, 64)
		if err != nil {
			handleError(w, r, &domain.ValidationError{Field: "durationSec", Message: "Укажите положительную длительность."})
			return
		}
		durationSec = &value
	}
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
	hint := header.Header.Get("Content-Type") + " " + strings.ToLower(header.Filename)
	mediaKind, contentType, ext := domain.SymptomAttachmentMediaType(sample, hint)
	if contentType == "" {
		sendError(w, http.StatusUnsupportedMediaType, "invalid_attachment",
			"Поддерживаются фото JPEG, PNG, WebP, аудио MP3, M4A, OGG, WebM, WAV и видео MP4, WebM, MOV.", "file")
		return
	}
	scope := carRequest(r)
	att := domain.SymptomAttachment{
		SymptomID:   symptomID,
		MediaKind:   mediaKind,
		ContentType: contentType,
		DurationSec: durationSec,
		FilePath:    carUploadPath(scope.CarScope, "symptoms/"+rand.Text()+ext),
	}
	hash := sha256.New()
	size, err := a.media.put(att.FilePath, io.TeeReader(reader, hash), domain.MaxAttachmentBytes)
	if err != nil {
		if errors.Is(err, uploads.ErrTooLarge) {
			attachmentTooLarge(w)
		} else {
			internalError(w, r, err)
		}
		return
	}
	att.SizeBytes = size
	att.FileDigest = hash.Sum(nil)
	repo, ok := symptomMediaRepo(r)
	if !ok {
		a.media.removeFiles(scope.CarScope, []string{att.FilePath})
		internalError(w, r, errors.New("symptom repository is unavailable"))
		return
	}
	saved, err := repo.CreateSymptomAttachment(r.Context(), att)
	if err != nil {
		a.media.removeFiles(scope.CarScope, []string{att.FilePath})
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusCreated, symptomAttachmentJSON(scope.CarID, saved))
}

func (a *garageAPI) deleteSymptomAttachment(w http.ResponseWriter, r *http.Request) {
	symptomID, ok := recordID(w, r)
	if !ok {
		return
	}
	attID, ok := attachmentID(w, r)
	if !ok {
		return
	}
	repo, ok := symptomMediaRepo(r)
	if !ok {
		internalError(w, r, errors.New("symptom repository is unavailable"))
		return
	}
	filePath, err := repo.DeleteSymptomAttachment(r.Context(), symptomID, attID)
	if err != nil {
		handleError(w, r, err)
		return
	}
	a.media.removeFiles(carRequest(r).CarScope, []string{filePath})
	w.WriteHeader(http.StatusNoContent)
}

func (a *garageAPI) symptomAttachmentFile(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	symptomID, ok := recordID(w, r)
	if !ok {
		return
	}
	attID, ok := attachmentID(w, r)
	if !ok {
		return
	}
	repo, ok := symptomMediaRepo(r)
	if !ok {
		internalError(w, r, errors.New("symptom repository is unavailable"))
		return
	}
	item, err := repo.SymptomAttachment(r.Context(), symptomID, attID)
	if err != nil {
		handleError(w, r, err)
		return
	}
	scope := carRequest(r)
	if !strings.HasPrefix(item.FilePath, carUploadPath(scope.CarScope, "symptoms")+"/") {
		handleError(w, r, store.ErrNotFound)
		return
	}
	file, err := a.media.Open(item.FilePath)
	if err != nil {
		handleError(w, r, store.ErrNotFound)
		return
	}
	defer file.Close()
	download := r.URL.Query().Get("download") == "1"
	if isPreviewImage(item.ContentType) && !download {
		preview, err := photopreview.Make(r.Context(), file, domain.MaxAttachmentBytes)
		serveImagePreview(w, r, item.FilePath, imagePreview{data: preview.Data, contentType: preview.ContentType}, err)
		return
	}
	if download {
		name := uploads.DisplayName("attachment"+symptomExtForContentType(item.ContentType), item.ContentType)
		w.Header().Set("Content-Type", item.ContentType)
		w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
		http.ServeContent(w, r, name, time.Time{}, file)
		return
	}
	w.Header().Set("Content-Type", item.ContentType)
	w.Header().Set("Content-Disposition", "inline")
	http.ServeContent(w, r, "attachment", time.Time{}, file)
}

type mechanicBriefCar struct {
	Name       string `json:"name"`
	Spec       string `json:"spec"`
	OdometerKm int64  `json:"odometerKm"`
	Powertrain string `json:"powertrain,omitempty"`
	VIN        string `json:"vin,omitempty"`
}

type mechanicBriefAttachment struct {
	ID          int64    `json:"id"`
	MediaKind   string   `json:"mediaKind"`
	ContentType string   `json:"contentType"`
	DurationSec *float64 `json:"durationSec"`
	SizeBytes   int64    `json:"sizeBytes"`
	CreatedAt   string   `json:"createdAt"`
	FileURL     string   `json:"fileUrl"`
}

type mechanicBriefSymptom struct {
	ID                int64                     `json:"id"`
	Date              string                    `json:"date"`
	OdometerKm        *int64                    `json:"odometerKm"`
	Note              string                    `json:"note"`
	AmbientTempC      *int                      `json:"ambientTempC"`
	DrivingConditions []domain.DrivingCondition `json:"drivingConditions"`
	Attachments       []mechanicBriefAttachment `json:"attachments"`
}

type mechanicBriefTotals struct {
	SymptomCount    int    `json:"symptomCount"`
	AttachmentCount int    `json:"attachmentCount"`
	EarliestDate    string `json:"earliestDate,omitempty"`
	LatestDate      string `json:"latestDate,omitempty"`
}

type mechanicBriefCosts struct {
	TotalKopecks int64 `json:"totalKopecks"`
	ExpenseCount int64 `json:"expenseCount"`
}

type mechanicBrief struct {
	GeneratedAt  string                      `json:"generatedAt"`
	Car          mechanicBriefCar            `json:"car"`
	Symptoms     []mechanicBriefSymptom      `json:"symptoms"`
	Totals       mechanicBriefTotals         `json:"totals"`
	Costs        *mechanicBriefCosts         `json:"costs,omitempty"`
	PrivateNotes []domain.SymptomPrivateNote `json:"privateNotes,omitempty"`
}

func mechanicBriefIncludes(r *http.Request) (vin, costs, notes bool, err error) {
	for _, raw := range r.URL.Query()["include"] {
		for _, token := range strings.Split(raw, ",") {
			switch strings.ToLower(strings.TrimSpace(token)) {
			case "":
			case "vin":
				vin = true
			case "costs":
				costs = true
			case "notes":
				notes = true
			case "private", "all":
				vin, costs, notes = true, true, true
			default:
				return false, false, false, &domain.ValidationError{Field: "include", Message: "Допустимы только vin, costs и notes."}
			}
		}
	}
	if v := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("includePrivate"))); v == "1" || v == "true" {
		vin, costs, notes = true, true, true
	}
	return vin, costs, notes, nil
}

func (a *garageAPI) mechanicBrief(w http.ResponseWriter, r *http.Request) {
	includeVIN, includeCosts, includeNotes, err := mechanicBriefIncludes(r)
	if err != nil {
		handleError(w, r, err)
		return
	}
	scope := carRequest(r)
	car, err := scope.garage.Car(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	entries, err := scope.garage.Symptoms(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	repo, ok := symptomMediaRepo(r)
	if !ok {
		internalError(w, r, errors.New("symptom repository is unavailable"))
		return
	}
	attachments, err := repo.SymptomAttachmentsForCar(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	bySymptom := make(map[int64][]mechanicBriefAttachment)
	for _, item := range attachments {
		bySymptom[item.SymptomID] = append(bySymptom[item.SymptomID], mechanicBriefAttachment{
			ID:          item.ID,
			MediaKind:   item.MediaKind,
			ContentType: item.ContentType,
			DurationSec: item.DurationSec,
			SizeBytes:   item.SizeBytes,
			CreatedAt:   item.CreatedAt,
			FileURL:     fmt.Sprintf("%s/symptoms/%d/attachments/%d/file", carURL(scope.CarID), item.SymptomID, item.ID),
		})
	}
	redact := store.RedactCarText(car.VIN, car.Plate, !includeVIN, !includeCosts)
	brief := mechanicBrief{
		GeneratedAt: domain.Timestamp(),
		Car: mechanicBriefCar{
			Name:       redact(car.Name),
			Spec:       redact(car.Spec),
			OdometerKm: car.OdometerKm,
			Powertrain: string(car.Powertrain),
		},
		Symptoms: make([]mechanicBriefSymptom, 0, len(entries)),
	}
	if includeVIN {
		brief.Car.VIN = car.VIN
	}
	attachmentCount := 0
	for _, entry := range entries {
		conditions := entry.DrivingConditions
		if conditions == nil {
			conditions = []domain.DrivingCondition{}
		}
		items := bySymptom[entry.ID]
		if items == nil {
			items = []mechanicBriefAttachment{}
		}
		if entry.FilePath != "" && entry.ContentType != "" {
			if mediaKind, ok := domain.SymptomMediaKindForContentType(entry.ContentType); ok {
				items = append(items, mechanicBriefAttachment{
					ID:          entry.ID,
					MediaKind:   mediaKind,
					ContentType: entry.ContentType,
					CreatedAt:   entry.Date,
					FileURL:     fmt.Sprintf("%s/symptoms/%d/file", carURL(scope.CarID), entry.ID),
				})
			}
		}
		attachmentCount += len(items)
		brief.Symptoms = append(brief.Symptoms, mechanicBriefSymptom{
			ID:                entry.ID,
			Date:              entry.Date,
			OdometerKm:        entry.OdometerKm,
			Note:              redact(entry.Note),
			AmbientTempC:      entry.AmbientTempC,
			DrivingConditions: conditions,
			Attachments:       items,
		})
	}
	brief.Totals = mechanicBriefTotals{SymptomCount: len(entries), AttachmentCount: attachmentCount}
	if len(entries) > 0 {
		earliest, latest := entries[len(entries)-1].Date, entries[0].Date
		for _, entry := range entries {
			if entry.Date < earliest {
				earliest = entry.Date
			}
			if entry.Date > latest {
				latest = entry.Date
			}
		}
		brief.Totals.EarliestDate, brief.Totals.LatestDate = earliest, latest
	}
	if includeCosts {
		total, count, err := repo.MechanicBriefCosts(r.Context())
		if err != nil {
			handleError(w, r, err)
			return
		}
		brief.Costs = &mechanicBriefCosts{TotalKopecks: total, ExpenseCount: count}
	}
	if includeNotes {
		notes, err := repo.MechanicBriefPrivateNotes(r.Context())
		if err != nil {
			handleError(w, r, err)
			return
		}
		for i := range notes {
			notes[i].Text = redact(notes[i].Text)
		}
		brief.PrivateNotes = notes
	}
	sendJSON(w, http.StatusOK, brief)
}

func (a *garageAPI) symptomReport(w http.ResponseWriter, r *http.Request) {
	repo := carRequest(r).garage
	car, err := repo.Car(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	entries, err := repo.Symptoms(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="`+symptomreport.Filename+`"`)
	if r.Method == http.MethodHead {
		return
	}
	if err := symptomreport.Write(r.Context(), w, a.media, car.Name, entries); err != nil {
		// The response may already contain media. Never finish a partial download.
		panic(http.ErrAbortHandler)
	}
}
