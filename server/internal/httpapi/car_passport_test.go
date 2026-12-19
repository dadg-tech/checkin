package httpapi_test

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

const passportPath = "/api/v1/cars/1/passport"

func TestCarPassportLifecycle(t *testing.T) {
	t.Parallel()
	type item struct {
		Key   string `json:"key"`
		Value string `json:"value"`
	}
	type snapshot struct {
		VIN   *string `json:"vin"`
		Items []item  `json:"items"`
	}

	dir := t.TempDir()
	garage := openGarage(t, dir, devConfig(), "")
	cookie := devLogin(t, garage.handler)
	call := func(method, body string) *httptest.ResponseRecorder {
		return request(garage.handler, method, passportPath, body, cookie)
	}
	requirePassport := func(t *testing.T, w *httptest.ResponseRecorder, vin string, items []item) {
		t.Helper()
		got := response[snapshot](t, w, http.StatusOK)
		if got.VIN == nil || *got.VIN != vin || got.Items == nil || !slices.Equal(got.Items, items) {
			t.Fatalf("passport = %s, want VIN %q and items %+v", w.Body.String(), vin, items)
		}
	}
	requirePassport(t, call("GET", ""), "", nil)
	const vin = "1HGCM82650A000000"
	longKey := strings.Repeat("Я", 40)
	longValue := strings.Repeat("🚗", 120)
	items := []item{{Key: "Масло", Value: "5W-30"}, {Key: longKey, Value: longValue}}
	body := fmt.Sprintf(`{"vin":" 1hgcm82650a000000 ","items":[{"key":" Масло ","value":" 5W-30 "},{"key":" %s ","value":" %s "}]}`, longKey, longValue)
	requirePassport(t, call("PUT", body), vin, items)
	garage.close()
	garage = openGarage(t, dir, devConfig(), "")
	requirePassport(t, call("GET", ""), vin, items)

	tooManyRows := make([]string, 13)
	for i := range tooManyRows {
		tooManyRows[i] = fmt.Sprintf(`{"key":"%d","value":"v"}`, i)
	}
	for _, tt := range []struct {
		name, body, field string
	}{
		{"omitted VIN", `{"items":[]}`, "vin"},
		{"omitted items", `{"vin":""}`, "items"},
		{"null VIN", `{"vin":null,"items":[]}`, "vin"},
		{"null items", `{"vin":"","items":null}`, "items"},
		{"malformed JSON", `{"vin":"","items":[`, ""},
		{"wrong VIN type", `{"vin":1,"items":[]}`, "vin"},
		{"wrong items type", `{"vin":"","items":{}}`, "items"},
		{"wrong key type", `{"vin":"","items":[{"key":1,"value":"v"}]}`, "items.key"},
		{"short VIN", `{"vin":"12345","items":[]}`, "vin"},
		{"excluded VIN character", `{"vin":"1HGCM82650A00000q","items":[]}`, "vin"},
		{"non-ASCII VIN", `{"vin":"1HGCM82650A00000ſ","items":[]}`, "vin"},
		{"duplicate folded key", `{"vin":"","items":[{"key":"Σ","value":"first"},{"key":" ς ","value":"second"}]}`, "items[1].key"},
		{"empty key", `{"vin":"","items":[{"key":" ","value":"v"}]}`, "items[0].key"},
		{"omitted value", `{"vin":"","items":[{"key":"k"}]}`, "items[0].value"},
		{"null row", `{"vin":"","items":[null]}`, "items[0].key"},
		{"newline", `{"vin":"","items":[{"key":"k","value":"v\nw"}]}`, "items[0].value"},
		{"next line", `{"vin":"","items":[{"key":"k","value":"v\u0085w"}]}`, "items[0].value"},
		{"line separator", `{"vin":"","items":[{"key":"k","value":"v\u2028w"}]}`, "items[0].value"},
		{"paragraph separator", `{"vin":"","items":[{"key":"k","value":"v\u2029w"}]}`, "items[0].value"},
		{"control character", `{"vin":"","items":[{"key":"k\u0000","value":"v"}]}`, "items[0].key"},
		{"long key", fmt.Sprintf(`{"vin":"","items":[{"key":"%sЯ","value":"v"}]}`, longKey), "items[0].key"},
		{"long value", fmt.Sprintf(`{"vin":"","items":[{"key":"k","value":"%s🚗"}]}`, longValue), "items[0].value"},
		{"too many rows", `{"vin":"","items":[` + strings.Join(tooManyRows, ",") + `]}`, "items"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got := response[errorEnvelope](t, call("PUT", tt.body), http.StatusBadRequest).Error
			wantCode := "validation_error"
			if tt.field == "" {
				wantCode = "invalid_json"
			}
			if got.Code != wantCode || got.Field != tt.field {
				t.Fatalf("error = %+v, want %s on %q", got, wantCode, tt.field)
			}
			requirePassport(t, call("GET", ""), vin, items)
		})
	}

	replacement := []item{{Key: "Воздушный фильтр", Value: "A-42"}}
	requirePassport(t, call("PUT", `{"vin":"","items":[{"key":"Воздушный фильтр","value":"A-42"}]}`), "", replacement)
	requirePassport(t, call("GET", ""), "", replacement)
	requirePassport(t, call("PUT", `{"vin":" ","items":[]}`), "", nil)
	requirePassport(t, call("GET", ""), "", nil)
}

func TestCarPassportRequiresSession(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	requireStatus(t, request(api, "GET", passportPath, "", nil), http.StatusUnauthorized)
	requireStatus(t, request(api, "PUT", passportPath, `{"vin":"1HGCM82650A000000","items":[]}`, nil), http.StatusUnauthorized)
}
