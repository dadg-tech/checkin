package httpapi

import (
	"context"
	"net/http"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

type mobileRecordsRepo interface {
	DocumentInbox(context.Context) (store.DocumentInbox, error)
	MobileRecords(context.Context) (store.MobileRecords, error)
	CreateCarNote(context.Context, store.CarNoteInput, string, *domain.Attachment) (store.CarNote, bool, error)
	CarNoteFile(context.Context, int64) (domain.Attachment, error)
	SaveDocumentExpiry(context.Context, string, *string) error
	MarkCarEventsRead(context.Context, []string) error
}

func (a *garageAPI) registerMobileRecords(registerCar func(string, ...carRoute)) {
	registerCar("/mobile-records", carRead("GET", a.mobileRecords))
	registerCar("/mobile-records/inbox", carRead("GET", a.documentInbox))
	registerCar("/mobile-records/notes", carRecord("POST", a.createCarNote))
	registerCar("/mobile-records/notes/{id}/file", carRead("GET", a.carNoteFile))
	registerCar("/mobile-records/expiry/license", carRecord("PUT", a.saveDocumentExpiry("license")))
	registerCar("/mobile-records/expiry/osago", carManage("PUT", a.saveDocumentExpiry("osago")))
	registerCar("/mobile-records/events/read", carRecord("POST", a.markCarEventsRead))
}

func (a *garageAPI) mobileRecords(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	response, err := carRequest(r).mobileRecords.MobileRecords(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, response)
}

func (a *garageAPI) documentInbox(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	response, err := carRequest(r).mobileRecords.DocumentInbox(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, response)
}

func (a *garageAPI) createCarNote(w http.ResponseWriter, r *http.Request) {
	key, ok := requiredIdempotencyKey(w, r)
	if !ok {
		return
	}
	var input store.CarNoteInput
	file, ok := a.decodeWithAttachment(w, r, &input)
	if !ok {
		return
	}
	scope := carRequest(r)
	note, created, err := scope.mobileRecords.CreateCarNote(r.Context(), input, key, file)
	if !created && file != nil {
		a.media.removeFiles(scope.CarScope, []string{file.FilePath})
	}
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, creationStatus(created), note)
}

func (a *garageAPI) carNoteFile(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	scope := carRequest(r)
	attachment, err := scope.mobileRecords.CarNoteFile(r.Context(), id)
	if err != nil {
		handleError(w, r, err)
		return
	}
	file, err := a.media.openAttachment(scope.CarScope, attachment.FilePath)
	if err != nil {
		sendError(w, http.StatusNotFound, "not_found", "Файл вложения не найден.", "")
		return
	}
	defer file.Close()
	if r.URL.Query().Get("download") == "1" || !isPreviewImage(attachment.ContentType) {
		serveOriginal(w, r, file, attachment.FilePath, attachment.OriginalName, attachment.ContentType)
		return
	}
	preview, err := makeImagePreview(r.Context(), file, domain.MaxAttachmentBytes)
	serveImagePreview(w, r, attachment.FilePath, preview, err)
}

func (a *garageAPI) saveDocumentExpiry(kind string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			Expiry nullableField[string] `json:"expiry"`
		}
		if !decodeJSON(w, r, &input, "expiry") {
			return
		}
		if !input.Expiry.Set {
			sendError(w, http.StatusBadRequest, "validation_error", "Укажите дату или очистите её.", "expiry")
			return
		}
		if err := carRequest(r).mobileRecords.SaveDocumentExpiry(r.Context(), kind, input.Expiry.Value); err != nil {
			handleError(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

func (a *garageAPI) markCarEventsRead(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Keys []string `json:"keys"`
	}
	if !decodeJSON(w, r, &input) {
		return
	}
	if err := carRequest(r).mobileRecords.MarkCarEventsRead(r.Context(), input.Keys); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
