package httpapi

import (
	"bufio"
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"strings"

	"checkin/server/internal/domain"
	"checkin/server/internal/photopreview"
	"checkin/server/internal/uploads"
)

// fileInput decodes JSON or multipart uploads and stages attachment files.
// Modules that accept uploads embed it, so request decoding does not depend
// on the full API container.
type fileInput struct {
	media *media
}

// Decode the ordinary JSON body or a multipart envelope with the same payload.
// The caller owns the staged file until the transaction commits.
func (a *fileInput) decodeWithAttachment(w http.ResponseWriter, r *http.Request, input any, nullable ...string) (*domain.Attachment, bool) {
	mediaType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if mediaType != "multipart/form-data" {
		return nil, decodeJSON(w, r, input, nullable...)
	}

	r.Body = http.MaxBytesReader(w, r.Body, domain.MaxAttachmentBytes+(128<<10))
	if err := r.ParseMultipartForm(domain.MaxAttachmentBytes); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			attachmentTooLarge(w)
		} else {
			sendError(w, http.StatusBadRequest, "invalid_attachment", "Не удалось разобрать multipart-запрос.", "")
		}
		return nil, false
	}
	defer r.MultipartForm.RemoveAll()

	payloads := r.MultipartForm.Value["payload"]
	if len(payloads) != 1 {
		sendError(w, http.StatusBadRequest, "invalid_json", "Не удалось прочитать данные формы вместе с файлом. Попробуйте отправить снова.", "payload")
		return nil, false
	}
	if len(payloads[0]) > maxJSONBodyBytes {
		sendError(w, http.StatusRequestEntityTooLarge, "body_too_large", "Запрос слишком большой. Сократите текст и попробуйте снова.", "")
		return nil, false
	}
	if !decodeJSONReader(w, strings.NewReader(payloads[0]), input, nullable...) {
		return nil, false
	}
	files := r.MultipartForm.File["file"]
	switch len(files) {
	case 0:
		return nil, true
	case 1:
		hash := sha256.New()
		staged, ok := a.stageAttachmentHeader(w, r, files[0], hash)
		if !ok {
			return nil, false
		}
		staged.FileDigest = hash.Sum(nil)
		return &staged, true
	default:
		sendError(w, http.StatusBadRequest, "invalid_attachment", "Можно прикрепить только один файл.", "file")
		return nil, false
	}
}

func (a *fileInput) stageAttachmentHeader(w http.ResponseWriter, r *http.Request, header *multipart.FileHeader, digest io.Writer) (domain.Attachment, bool) {
	return a.stageAttachmentHeaderRule(w, r, header, digest, domain.ValidAttachmentContentType, "Поддерживаются JPEG, PNG, WebP и PDF.")
}

func (a *fileInput) stageImageAttachmentHeader(w http.ResponseWriter, r *http.Request, header *multipart.FileHeader, digest io.Writer) (domain.Attachment, bool) {
	return a.stageAttachmentHeaderRule(w, r, header, digest, isPreviewImage, "Поддерживаются только JPEG, PNG и WebP.")
}

func (a *fileInput) stageAttachmentHeaderRule(w http.ResponseWriter, r *http.Request, header *multipart.FileHeader, digest io.Writer, valid func(string) bool, invalidMessage string) (domain.Attachment, bool) {
	if header.Size > domain.MaxAttachmentBytes {
		attachmentTooLarge(w)
		return domain.Attachment{}, false
	}
	file, err := header.Open()
	if err != nil {
		internalError(w, r, err)
		return domain.Attachment{}, false
	}
	defer file.Close()

	reader := bufio.NewReader(io.LimitReader(file, domain.MaxAttachmentBytes+1))
	sample, err := reader.Peek(512)
	if err != nil && !errors.Is(err, io.EOF) {
		internalError(w, r, err)
		return domain.Attachment{}, false
	}
	if len(sample) == 0 {
		sendError(w, http.StatusBadRequest, "invalid_attachment", "Файл пустой.", "file")
		return domain.Attachment{}, false
	}
	contentType := http.DetectContentType(sample)
	if !valid(contentType) {
		sendError(w, http.StatusUnsupportedMediaType, "invalid_attachment", invalidMessage, "file")
		return domain.Attachment{}, false
	}

	originalName := uploads.DisplayName(header.Filename, contentType)
	var src io.Reader = reader
	if digest != nil {
		// Preserve the request fingerprint across retries of uploads made by older servers.
		src = io.TeeReader(src, digest)
	}
	if isPreviewImage(contentType) {
		data, err := io.ReadAll(src)
		if err != nil {
			internalError(w, r, err)
			return domain.Attachment{}, false
		}
		if len(data) > domain.MaxAttachmentBytes {
			attachmentTooLarge(w)
			return domain.Attachment{}, false
		}
		data, contentType, err = photopreview.StripMetadata(r.Context(), data, contentType)
		if err != nil {
			sendError(w, http.StatusUnprocessableEntity, "invalid_attachment", "Не удалось обработать изображение.", "file")
			return domain.Attachment{}, false
		}
		if !enforceMediaQuota(w, r, a.media, int64(len(data)), 1, false) {
			return domain.Attachment{}, false
		}
		src = bytes.NewReader(data)
	} else if !enforceMediaQuota(w, r, a.media, header.Size, 1, false) {
		return domain.Attachment{}, false
	}
	relPath := carUploadPath(carRequest(r).CarScope, "attachments/att-"+rand.Text()+uploads.ExtensionForContentType(contentType))
	sizeBytes, err := a.media.put(relPath, src, domain.MaxAttachmentBytes)
	if errors.Is(err, uploads.ErrTooLarge) {
		attachmentTooLarge(w)
		return domain.Attachment{}, false
	}
	if err != nil {
		internalError(w, r, err)
		return domain.Attachment{}, false
	}

	return domain.Attachment{
		FilePath:     relPath,
		OriginalName: originalName,
		ContentType:  contentType,
		SizeBytes:    sizeBytes,
	}, true
}
