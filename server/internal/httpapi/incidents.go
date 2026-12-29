package httpapi

import (
	"errors"
	"net/http"
	"strconv"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func quarantineIncidentFile(a *maintenanceAPI, r *http.Request, path string) {
	a.media.removeFiles(carRequest(r).CarScope, []string{path})
}

func (a *maintenanceAPI) incidentCases(w http.ResponseWriter, r *http.Request) {
	items, err := carRequest(r).policiesIncidents.IncidentCases(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, itemList[domain.IncidentCase]{Items: items})
}

func (a *maintenanceAPI) incidentCase(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	c, err := carRequest(r).policiesIncidents.IncidentCase(r.Context(), id)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, c)
}

func (a *maintenanceAPI) createIncidentCase(w http.ResponseWriter, r *http.Request) {
	var input domain.IncidentCaseInput
	if !decodeJSON(w, r, &input) {
		return
	}
	c, err := carRequest(r).policiesIncidents.CreateIncidentCase(r.Context(), input)
	if err != nil {
		handleError(w, r, err)
		return
	}
	w.Header().Set("Location", carURL(carRequest(r).CarID)+"/incidents/"+strconv.FormatInt(c.ID, 10))
	sendJSON(w, http.StatusCreated, c)
}

func (a *maintenanceAPI) updateIncidentCase(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	var input domain.IncidentCaseInput
	if !decodeJSON(w, r, &input) {
		return
	}
	c, err := carRequest(r).policiesIncidents.UpdateIncidentCase(r.Context(), id, input)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, c)
}

func (a *maintenanceAPI) deleteIncidentCase(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	paths, err := carRequest(r).policiesIncidents.DeleteIncidentCase(r.Context(), id)
	if err != nil {
		handleError(w, r, err)
		return
	}
	a.media.removeFiles(carRequest(r).CarScope, paths)
	w.WriteHeader(http.StatusNoContent)
}

func (a *maintenanceAPI) incidentCaseFiles(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	files, err := carRequest(r).policiesIncidents.IncidentCaseFiles(r.Context(), id)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, itemList[domain.IncidentCaseFile]{Items: files})
}

func (a *maintenanceAPI) uploadIncidentCaseFile(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, domain.MaxAttachmentBytes+(64<<10))
	if err := r.ParseMultipartForm(domain.MaxAttachmentBytes); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			attachmentTooLarge(w)
		} else {
			sendError(w, http.StatusBadRequest, "invalid_attachment", "Передайте файл в поле file.", "file")
		}
		return
	}
	defer r.MultipartForm.RemoveAll()
	files := r.MultipartForm.File["file"]
	if len(files) == 0 {
		sendError(w, http.StatusBadRequest, "invalid_attachment", "Добавьте файл к делу.", "file")
		return
	}
	staged, ok := a.stageImageAttachmentHeader(w, r, files[0], nil)
	if !ok {
		return
	}
	file, err := carRequest(r).policiesIncidents.AddIncidentCaseFile(r.Context(), id, domain.IncidentCaseFile{
		FilePath: staged.FilePath, OriginalName: staged.OriginalName,
		MimeType: staged.ContentType, SizeBytes: staged.SizeBytes,
	})
	if err != nil {
		quarantineIncidentFile(a, r, staged.FilePath)
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusCreated, file)
}

func incidentFileID(r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("fileId"), 10, 64)
	return id, err == nil && id > 0
}

func (a *maintenanceAPI) incidentCaseFile(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	fileID, ok := incidentFileID(r)
	if !ok {
		handleError(w, r, store.ErrNotFound)
		return
	}
	file, err := carRequest(r).policiesIncidents.IncidentCaseFile(r.Context(), id, fileID)
	if err != nil {
		handleError(w, r, err)
		return
	}
	opened, err := a.media.openAttachment(carRequest(r).CarScope, file.FilePath)
	if err != nil {
		sendError(w, http.StatusNotFound, "not_found", "Файл дела не найден.", "")
		return
	}
	defer opened.Close()
	w.Header().Set("Cache-Control", "private, no-store")
	serveOriginal(w, r, opened, file.FilePath, file.OriginalName, file.MimeType)
}

func (a *maintenanceAPI) deleteIncidentCaseFile(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	fileID, ok := incidentFileID(r)
	if !ok {
		handleError(w, r, store.ErrNotFound)
		return
	}
	path, err := carRequest(r).policiesIncidents.DeleteIncidentCaseFile(r.Context(), id, fileID)
	if err != nil {
		handleError(w, r, err)
		return
	}
	quarantineIncidentFile(a, r, path)
	w.WriteHeader(http.StatusNoContent)
}

func (a *maintenanceAPI) exportIncidentCase(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	dossier, err := carRequest(r).policiesIncidents.IncidentDossier(r.Context(), id)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, dossier)
}
