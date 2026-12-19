package httpapi_test

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func makeTestCarPNG(w, h int, transparentMargin bool) []byte {
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	padX, padY := 0, 0
	if transparentMargin {
		padX, padY = w/8, h/8
	}
	for y := padY; y < h-padY; y++ {
		for x := padX; x < w-padX; x++ {
			img.SetNRGBA(x, y, color.NRGBA{R: 40, G: 90, B: 160, A: 255})
		}
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	return buf.Bytes()
}

func multipartUpload(t *testing.T, api http.Handler, url string, pngBytes []byte, cookie *http.Cookie) *httptest.ResponseRecorder {
	t.Helper()
	var body bytes.Buffer
	w := multipart.NewWriter(&body)
	part, err := w.CreateFormFile("file", "car.png")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write(pngBytes); err != nil {
		t.Fatal(err)
	}
	_ = w.Close()
	req := httptest.NewRequest(http.MethodPost, url, &body)
	req.Header.Set("Content-Type", w.FormDataContentType())
	req.AddCookie(cookie)
	rec := httptest.NewRecorder()
	api.ServeHTTP(rec, req)
	return rec
}

func TestStudioCoverRequiresConfiguration(t *testing.T) {
	t.Parallel()
	api := openOpenAIGarage(t, nil).handler
	owner := devLogin(t, api)
	carID := listCars(t, api, owner)[0].ID
	status := response[struct{ Available bool }](t, request(api, "GET", carPath(carID)+"/photo/studio/status", "", owner), 200)
	if status.Available {
		t.Fatal("expected studio AI disabled without OPENAI_API_KEY")
	}
	requireStatus(t, request(api, "POST", carPath(carID)+"/photo/studio/preview", "{}", owner), 503)
}

func TestStudioCoverPreviewApplyAndFailurePreservesCover(t *testing.T) {
	t.Parallel()
	generatedPNG := makeTestCarPNG(400, 220, true)
	var failImage atomic.Bool
	var failVision atomic.Bool
	var visionImage atomic.Value

	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer test-studio-key" {
			t.Errorf("missing auth header: %q", r.Header.Get("Authorization"))
		}
		switch r.URL.Path {
		case "/v1/images/edits":
			if failImage.Load() {
				http.Error(w, "upstream failure", http.StatusInternalServerError)
				return
			}
			if err := r.ParseMultipartForm(16 << 20); err != nil {
				t.Errorf("parse multipart: %v", err)
			}
			if got := r.FormValue("model"); got != "gpt-image-1" {
				t.Errorf("model = %q, want gpt-image-1", got)
			}
			if got := r.FormValue("background"); got != "transparent" {
				t.Errorf("background = %q, want transparent", got)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []map[string]string{
					{"b64_json": base64.StdEncoding.EncodeToString(generatedPNG)},
				},
			})
		case "/v1/chat/completions":
			if failVision.Load() {
				http.Error(w, "vision unavailable", http.StatusServiceUnavailable)
				return
			}
			var chat struct {
				Messages []struct {
					Content json.RawMessage `json:"content"`
				} `json:"messages"`
			}
			if err := json.NewDecoder(r.Body).Decode(&chat); err != nil {
				t.Errorf("decode chat request: %v", err)
			} else if len(chat.Messages) > 1 {
				var parts []struct {
					ImageURL *struct {
						URL    string `json:"url"`
						Detail string `json:"detail"`
					} `json:"image_url"`
				}
				if err := json.Unmarshal(chat.Messages[1].Content, &parts); err == nil {
					for _, part := range parts {
						if part.ImageURL == nil {
							continue
						}
						if part.ImageURL.Detail != "high" {
							t.Errorf("vision detail = %q, want high", part.ImageURL.Detail)
						}
						if raw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(part.ImageURL.URL, "data:image/png;base64,")); err == nil {
							visionImage.Store(raw)
						}
					}
				}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"choices": []map[string]any{
					{
						"message": map[string]string{
							"content": `{"lights":[{"x":104,"y":286,"rx":66,"ry":58},{"x":418,"y":289,"rx":88,"ry":60}]}`,
						},
					},
				},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer service.Close()

	garage := openOpenAIGarage(t, map[string]string{
		"OPENAI_BASE_URL":    service.URL + "/v1",
		"OPENAI_API_KEY":     "test-studio-key",
		"OPENAI_IMAGE_MODEL": "gpt-image-1",
	})
	api := garage.handler
	owner := loginAs(t, api, 301)
	carID := listCars(t, api, owner)[0].ID
	basePath := carPath(carID)

	status := response[struct {
		Available  bool   `json:"available"`
		ImageModel string `json:"imageModel"`
	}](t, request(api, "GET", basePath+"/photo/studio/status", "", owner), 200)
	if !status.Available || status.ImageModel != "gpt-image-1" {
		t.Fatalf("unexpected status: %+v", status)
	}

	// Upload a regular photo first.
	origPhoto := makeTestCarPNG(200, 140, false)
	beforeCar := response[struct {
		PhotoURL    *string `json:"photoUrl"`
		StudioCover bool    `json:"studioCover"`
	}](t, multipartUpload(t, api, basePath+"/photo", origPhoto, owner), 200)
	if beforeCar.PhotoURL == nil || beforeCar.StudioCover {
		t.Fatalf("expected non-studio original photo, got %+v", beforeCar)
	}

	// Failure during AI generation must preserve existing cover untouched.
	failImage.Store(true)
	requireStatus(t, request(api, "POST", basePath+"/photo/studio/preview", "{}", owner), 502)
	afterFail := response[struct {
		PhotoURL    *string `json:"photoUrl"`
		StudioCover bool    `json:"studioCover"`
	}](t, request(api, "GET", basePath, "", owner), 200)
	if afterFail.PhotoURL == nil || *afterFail.PhotoURL != *beforeCar.PhotoURL || afterFail.StudioCover {
		t.Fatalf("cover changed on failed generation: %+v vs %+v", afterFail, beforeCar)
	}
	failImage.Store(false)

	// Successful preview does not replace current cover until apply is called.
	preview := response[struct {
		PreviewID      string `json:"previewId"`
		PreviewDataURL string `json:"previewDataUrl"`
		StudioLights   []struct {
			X  float64 `json:"x"`
			Y  float64 `json:"y"`
			RX float64 `json:"rx"`
			RY float64 `json:"ry"`
		} `json:"studioLights"`
	}](t, request(api, "POST", basePath+"/photo/studio/preview", "{}", owner), 200)
	if preview.PreviewID == "" || !strings.HasPrefix(preview.PreviewDataURL, "data:image/png;base64,") {
		t.Fatalf("invalid preview payload: %+v", preview)
	}
	if len(preview.StudioLights) != 2 || preview.StudioLights[0].X != 104 || preview.StudioLights[1].X != 418 {
		t.Fatalf("unexpected lights: %+v", preview.StudioLights)
	}
	rawPreviewPNG, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(preview.PreviewDataURL, "data:image/png;base64,"))
	if err != nil {
		t.Fatalf("decode preview png: %v", err)
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(rawPreviewPNG))
	if err != nil || cfg.Width != 1220 || cfg.Height != 555 {
		t.Fatalf("expected 1220x555 studio canvas, got %dx%d (err=%v)", cfg.Width, cfg.Height, err)
	}

	// Vision receives an annotated gridded copy on a dark backdrop, not the stored PNG.
	rawVisionPNG, ok := visionImage.Load().([]byte)
	if !ok || len(rawVisionPNG) == 0 {
		t.Fatal("vision request did not include a PNG image")
	}
	if bytes.Equal(rawVisionPNG, rawPreviewPNG) {
		t.Fatal("vision image should be the annotated gridded copy, not the unannotated preview")
	}
	visionCfg, _, err := image.DecodeConfig(bytes.NewReader(rawVisionPNG))
	if err != nil || visionCfg.Width != 1220 || visionCfg.Height != 555 {
		t.Fatalf("expected gridded vision PNG 1220x555, got %dx%d (err=%v)", visionCfg.Width, visionCfg.Height, err)
	}
	gridImg, _, err := image.Decode(bytes.NewReader(rawVisionPNG))
	if err != nil {
		t.Fatalf("decode gridded vision image: %v", err)
	}
	bgPixel := color.NRGBAModel.Convert(gridImg.At(0, 0)).(color.NRGBA)
	if bgPixel != (color.NRGBA{R: 0x0b, G: 0x10, B: 0x18, A: 0xff}) {
		t.Fatalf("vision background = %+v, want opaque #0b1018", bgPixel)
	}
	linePixel := color.NRGBAModel.Convert(gridImg.At(100, 0)).(color.NRGBA)
	if linePixel == bgPixel {
		t.Fatalf("expected grid line at x=100, got background %+v", linePixel)
	}

	stillBefore := response[struct {
		PhotoURL    *string `json:"photoUrl"`
		StudioCover bool    `json:"studioCover"`
	}](t, request(api, "GET", basePath, "", owner), 200)
	if stillBefore.StudioCover || *stillBefore.PhotoURL != *beforeCar.PhotoURL {
		t.Fatalf("preview unexpectedly overwrote cover: %+v", stillBefore)
	}

	// Apply installs the studio cover + headlight coordinates.
	applied := response[struct {
		StudioCover  bool   `json:"studioCover"`
		PhotoStyle   string `json:"photoStyle"`
		StudioLights []struct {
			X float64 `json:"x"`
		} `json:"studioLights"`
	}](t, request(api, "POST", basePath+"/photo/studio/apply", fmt.Sprintf(`{"previewId":%q}`, preview.PreviewID), owner), 200)
	if !applied.StudioCover || applied.PhotoStyle != "studio" || len(applied.StudioLights) != 2 {
		t.Fatalf("unexpected applied car: %+v", applied)
	}

	// Reusing the same previewId returns 404.
	requireStatus(t, request(api, "POST", basePath+"/photo/studio/apply", fmt.Sprintf(`{"previewId":%q}`, preview.PreviewID), owner), 404)
	rows, err := garage.db.AIModelMetrics(t.Context(), "2000-01-01", "2100-01-01")
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 2 || rows[0].Feature != "studio_cover" || rows[0].ConfirmedCount != 1 ||
		rows[0].OkCalls != 1 || rows[0].ErrorCalls != 1 || rows[1].Feature != "studio_lights" || rows[1].OkCalls != 1 {
		t.Fatalf("unexpected studio analytics: %+v", rows)
	}

	// Vision failure returns no headlights (no hardcoded fallback positions).
	failVision.Store(true)
	fallbackPreview := response[struct {
		PreviewID    string `json:"previewId"`
		StudioLights []struct {
			X float64 `json:"x"`
		} `json:"studioLights"`
	}](t, multipartUpload(t, api, basePath+"/photo/studio/preview", origPhoto, owner), 200)
	if fallbackPreview.StudioLights == nil || len(fallbackPreview.StudioLights) != 0 {
		t.Fatalf("expected empty JSON array for headlights when vision fails, got %#v", fallbackPreview.StudioLights)
	}

	// Apply can override headlight coordinates explicitly.
	customApplied := response[struct {
		StudioCover  bool `json:"studioCover"`
		StudioLights []struct {
			X  float64 `json:"x"`
			Y  float64 `json:"y"`
			RX float64 `json:"rx"`
			RY float64 `json:"ry"`
		} `json:"studioLights"`
	}](t, request(api, "POST", basePath+"/photo/studio/apply",
		fmt.Sprintf(`{"previewId":%q,"studioLights":[{"x":222,"y":333,"rx":55,"ry":40}]}`, fallbackPreview.PreviewID), owner), 200)
	if !customApplied.StudioCover || len(customApplied.StudioLights) != 1 ||
		customApplied.StudioLights[0].X != 222 || customApplied.StudioLights[0].Y != 333 ||
		customApplied.StudioLights[0].RX != 55 || customApplied.StudioLights[0].RY != 40 {
		t.Fatalf("unexpected custom-light apply: %+v", customApplied)
	}

	// Apply with an explicit empty array clears all headlights.
	clearPreview := response[struct {
		PreviewID string `json:"previewId"`
	}](t, multipartUpload(t, api, basePath+"/photo/studio/preview", origPhoto, owner), 200)
	clearedApplied := response[struct {
		StudioCover  bool `json:"studioCover"`
		StudioLights []struct {
			X float64 `json:"x"`
		} `json:"studioLights"`
	}](t, request(api, "POST", basePath+"/photo/studio/apply",
		fmt.Sprintf(`{"previewId":%q,"studioLights":[]}`, clearPreview.PreviewID), owner), 200)
	if !clearedApplied.StudioCover || len(clearedApplied.StudioLights) != 0 {
		t.Fatalf("expected cleared headlights, got %+v", clearedApplied)
	}
}

func TestUpdateCarStudioLights(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner := devLogin(t, api)
	carID := listCars(t, api, owner)[0].ID
	path := carPath(carID)
	type lightsResponse struct {
		StudioLights []struct {
			X  float64 `json:"x"`
			Y  float64 `json:"y"`
			RX float64 `json:"rx"`
			RY float64 `json:"ry"`
		} `json:"studioLights"`
	}
	set := response[lightsResponse](t, request(api, "PATCH", path,
		`{"studioLights":[{"x":150,"y":210,"rx":60,"ry":45},{"x":430,"y":215,"rx":75,"ry":50}]}`, owner), 200)
	if len(set.StudioLights) != 2 || set.StudioLights[0].X != 150 || set.StudioLights[0].Y != 210 ||
		set.StudioLights[1].X != 430 || set.StudioLights[1].RX != 75 {
		t.Fatalf("unexpected updated studioLights: %+v", set.StudioLights)
	}
	kept := response[lightsResponse](t, request(api, "PATCH", path, `{"photoFocalY":42}`, owner), 200)
	if len(kept.StudioLights) != 2 || kept.StudioLights[1].X != 430 {
		t.Fatalf("PATCH without studioLights changed them: %+v", kept.StudioLights)
	}
	requireStatus(t, request(api, "PATCH", path, `{"studioLights":[{}]}`, owner), 400)
	afterInvalid := response[lightsResponse](t, request(api, "GET", path, "", owner), 200)
	if len(afterInvalid.StudioLights) != 2 || afterInvalid.StudioLights[0].X != 150 {
		t.Fatalf("invalid PATCH studioLights overwrote saved lights: %+v", afterInvalid.StudioLights)
	}
	cleared := response[lightsResponse](t, request(api, "PATCH", path, `{"studioLights":[]}`, owner), 200)
	if len(cleared.StudioLights) != 0 {
		t.Fatalf("expected studioLights cleared, got %+v", cleared.StudioLights)
	}
	got := response[lightsResponse](t, request(api, "GET", path, "", owner), 200)
	if len(got.StudioLights) != 0 {
		t.Fatalf("expected stored studioLights cleared, got %+v", got.StudioLights)
	}
}
