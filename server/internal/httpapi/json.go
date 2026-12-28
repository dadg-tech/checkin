package httpapi

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
)

type errorDetail struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	Field   string `json:"field,omitempty"`
}

func sendJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func sendError(w http.ResponseWriter, status int, code, message, field string) {
	sendJSON(w, status, struct {
		Error errorDetail `json:"error"`
	}{errorDetail{Code: code, Message: message, Field: field}})
}

const maxJSONBodyBytes = 64 << 10

func decodeJSON(w http.ResponseWriter, r *http.Request, dest any, nullable ...string) bool {
	return decodeJSONReader(w, http.MaxBytesReader(w, r.Body, maxJSONBodyBytes), dest, nullable...)
}

// decodeOptionalJSON accepts an empty body (including chunked requests with
// unknown length) as no-op and otherwise validates JSON like decodeJSON.
func decodeOptionalJSON(w http.ResponseWriter, r *http.Request, dest any, nullable ...string) bool {
	if r.Body == nil {
		return true
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxJSONBodyBytes))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			sendError(w, http.StatusRequestEntityTooLarge, "body_too_large", "Запрос слишком большой. Сократите текст или уменьшите файл и попробуйте снова.", "")
		} else {
			sendError(w, http.StatusBadRequest, "invalid_json", "Не удалось прочитать переданные данные. Обновите страницу и повторите действие.", "")
		}
		return false
	}
	if len(bytes.TrimSpace(body)) == 0 {
		return true
	}
	return decodeJSONReader(w, bytes.NewReader(body), dest, nullable...)
}

func decodeJSONReader(w http.ResponseWriter, src io.Reader, dest any, nullable ...string) bool {
	var raw json.RawMessage
	in := json.NewDecoder(src)
	err := in.Decode(&raw)
	if err == nil {
		err = in.Decode(new(json.RawMessage))
		if errors.Is(err, io.EOF) {
			err = nil
		} else if err == nil {
			err = errors.New("unexpected second JSON value")
		}
	}
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			sendError(w, http.StatusRequestEntityTooLarge, "body_too_large", "Запрос слишком большой. Сократите текст или уменьшите файл и попробуйте снова.", "")
		} else {
			sendError(w, http.StatusBadRequest, "invalid_json", "Не удалось прочитать переданные данные. Обновите страницу и повторите действие.", "")
		}
		return false
	}

	var fields map[string]json.RawMessage
	if err = json.Unmarshal(raw, &fields); err != nil || fields == nil {
		sendError(w, http.StatusBadRequest, "invalid_json", "Не удалось прочитать переданные данные. Обновите страницу и повторите действие.", "")
		return false
	}
	for field, value := range fields {
		if bytes.Equal(value, []byte("null")) && !slices.Contains(nullable, field) {
			sendError(w, http.StatusBadRequest, "validation_error", "Обязательное поле не заполнено. Проверьте форму и попробуйте снова.", field)
			return false
		}
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err = decoder.Decode(dest); err != nil {
		var typeErr *json.UnmarshalTypeError
		if errors.As(err, &typeErr) {
			sendError(w, http.StatusBadRequest, "validation_error", "Значение поля указано неверно. Проверьте данные и попробуйте снова.", typeErr.Field)
		} else {
			sendError(w, http.StatusBadRequest, "invalid_json", "Часть данных не распознана. Обновите страницу и повторите действие.", "")
		}
		return false
	}
	return true
}

type nullableField[T any] struct {
	Set   bool
	Value *T
}

func (f *nullableField[T]) UnmarshalJSON(raw []byte) error {
	f.Set = true
	return json.Unmarshal(raw, &f.Value)
}

func (f nullableField[T]) apply(dest **T) {
	if f.Set {
		*dest = f.Value
	}
}

func applyValue[T any](dest, value *T) {
	if value != nil {
		*dest = *value
	}
}

type itemList[T any] struct {
	Items []T `json:"items"`
}
