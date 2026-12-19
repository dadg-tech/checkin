package httpapi

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"image"
	"image/color"
	stddraw "image/draw"
	"image/png"
	"io"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"checkin/server/internal/ai"
	"checkin/server/internal/domain"
	"checkin/server/internal/photopreview"

	"golang.org/x/image/draw"
)

const (
	studioCanvasW           = 1220
	studioCanvasH           = 555
	studioFitMaxW           = 1100
	studioFitMaxH           = 440
	studioFloorBaselineY    = 496
	studioPreviewTTL        = 15 * time.Minute
	maxStudioPreviewEntries = 16
)

type studioPreviewEntry struct {
	userID    domain.UserID
	carID     domain.CarID
	pngData   []byte
	lights    []domain.StudioLight
	createdAt time.Time
	metricID  int64
}

type studioPreviewCache struct {
	mu       sync.Mutex
	previews map[string]studioPreviewEntry
}

func (a *API) registerStudioCover(registerCar func(string, ...route)) {
	cache := &studioPreviewCache{previews: make(map[string]studioPreviewEntry)}
	registerCar("/photo/studio/status", route{"GET", a.studioCoverStatus})
	registerCar("/photo/studio/preview", route{"POST", func(w http.ResponseWriter, r *http.Request) {
		a.studioCoverPreview(cache, w, r)
	}})
	registerCar("/photo/studio/apply", route{"POST", func(w http.ResponseWriter, r *http.Request) {
		a.studioCoverApply(cache, w, r)
	}})
}

func (p *studioPreviewCache) storePreview(entry studioPreviewEntry) string {
	p.mu.Lock()
	defer p.mu.Unlock()
	now := time.Now()
	for id, existing := range p.previews {
		if now.Sub(existing.createdAt) > studioPreviewTTL {
			delete(p.previews, id)
		}
	}
	for len(p.previews) >= maxStudioPreviewEntries {
		var oldestID string
		var oldestAt time.Time
		for id, existing := range p.previews {
			if oldestID == "" || existing.createdAt.Before(oldestAt) {
				oldestID = id
				oldestAt = existing.createdAt
			}
		}
		if oldestID == "" {
			break
		}
		delete(p.previews, oldestID)
	}
	id := rand.Text()
	entry.createdAt = now
	p.previews[id] = entry
	return id
}

func (p *studioPreviewCache) takePreview(id string, userID domain.UserID, carID domain.CarID) (studioPreviewEntry, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	entry, ok := p.previews[id]
	if !ok {
		return studioPreviewEntry{}, false
	}
	if time.Since(entry.createdAt) > studioPreviewTTL {
		delete(p.previews, id)
		return studioPreviewEntry{}, false
	}
	if entry.userID != userID || entry.carID != carID {
		return studioPreviewEntry{}, false
	}
	delete(p.previews, id)
	return entry, true
}

func (a *API) studioCoverStatus(w http.ResponseWriter, r *http.Request) {
	if !a.ai.HasStudio() || !a.aiAvailable(r, true) {
		sendJSON(w, http.StatusOK, map[string]bool{"available": false})
		return
	}
	config := a.ai.ImageConfig()
	sendJSON(w, http.StatusOK, map[string]any{
		"available": true, "provider": config.Host, "imageModel": config.Model,
	})
}

func (a *API) studioCoverPreview(p *studioPreviewCache, w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	if !a.requireAIClub(w, r) {
		return
	}
	if !a.ai.HasStudio() {
		sendError(w, http.StatusServiceUnavailable, "studio_ai_disabled", "ИИ-обработка фото не подключена на сервере.", "")
		return
	}

	sourcePreview, err := a.readStudioSource(r, scope)
	if err != nil {
		var statusErr *studioHTTPError
		if errors.As(err, &statusErr) {
			sendError(w, statusErr.status, statusErr.code, statusErr.message, statusErr.field)
			return
		}
		handleError(w, r, err)
		return
	}

	rawPNG, metricID, err := a.ai.GenerateStudioCover(r.Context(), aiScope(r), sourcePreview.Data, sourcePreview.ContentType)
	switch {
	case err == nil:
	case r.Context().Err() != nil:
		return
	case sendAIQuotaError(w, err):
		return
	case errors.Is(err, ai.ErrRateLimited):
		w.Header().Set("Retry-After", "60")
		sendError(w, http.StatusTooManyRequests, "rate_limited", "Слишком много запросов на обработку фото. Попробуйте через минуту.", "")
		return
	case errors.Is(err, ai.ErrBusy):
		sendError(w, http.StatusServiceUnavailable, "studio_ai_busy", "ИИ-обработка сейчас занята. Попробуйте через несколько секунд.", "")
		return
	default:
		sendError(w, http.StatusBadGateway, "studio_ai_failed", "Не удалось обработать фото через ИИ. Текущая обложка сохранена — попробуйте ещё раз.", "")
		return
	}

	framedPNG, err := frameStudioCanvas(rawPNG)
	if err != nil {
		sendError(w, http.StatusBadGateway, "studio_ai_failed", "ИИ вернул некорректное изображение. Текущая обложка сохранена — попробуйте ещё раз.", "")
		return
	}

	lights := a.detectStudioLights(r, framedPNG)
	if lights == nil {
		lights = []domain.StudioLight{}
	}
	previewID := p.storePreview(studioPreviewEntry{
		userID:   scope.UserID,
		carID:    scope.CarID,
		pngData:  framedPNG,
		metricID: metricID,
		lights:   lights,
	})

	sendJSON(w, http.StatusOK, map[string]any{
		"previewId":      previewID,
		"previewDataUrl": "data:image/png;base64," + base64.StdEncoding.EncodeToString(framedPNG),
		"studioLights":   lights,
	})
}

func (a *API) studioCoverApply(p *studioPreviewCache, w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	if !a.requireAIClub(w, r) {
		return
	}
	if !a.ai.HasStudio() {
		sendError(w, http.StatusServiceUnavailable, "studio_ai_disabled", "ИИ-обработка фото не подключена на сервере.", "")
		return
	}
	var input struct {
		PreviewID    string                `json:"previewId"`
		StudioLights *[]domain.StudioLight `json:"studioLights"`
	}
	if !decodeJSON(w, r, &input) {
		return
	}
	input.PreviewID = strings.TrimSpace(input.PreviewID)
	if input.PreviewID == "" {
		sendError(w, http.StatusBadRequest, "invalid_preview", "Укажите previewId для установки обложки.", "previewId")
		return
	}
	entry, ok := p.takePreview(input.PreviewID, scope.UserID, scope.CarID)
	if !ok {
		sendError(w, http.StatusNotFound, "preview_expired", "Предпросмотр устарел или не найден. Сгенерируйте обложку ещё раз.", "previewId")
		return
	}

	lights := entry.lights
	if input.StudioLights != nil {
		lights = sanitizeStudioLights(*input.StudioLights)
	}

	preview, err := makeImagePreview(r.Context(), bytes.NewReader(entry.pngData), maxPhotoSize)
	if err != nil {
		sendError(w, http.StatusUnprocessableEntity, "preview_unavailable", "Не удалось подготовить студийную обложку.", "")
		return
	}
	name := carUploadPath(scope.CarScope, studioPhotoPrefix+rand.Text())
	if _, err := a.files.Put(name, bytes.NewReader(entry.pngData), maxPhotoSize); err != nil {
		internalError(w, r, err)
		return
	}

	a.photoMu.Lock()
	car, previous, err := scope.repo.ReplaceStudioPhoto(r.Context(), name, "image/png", lights)
	if err != nil {
		a.removePhoto(scope.CarScope, &name)
	} else {
		a.removePhoto(scope.CarScope, previous)
		if len(preview.data) <= maxCachedPreviewBytes {
			a.previews.reserve(name).image = preview
		}
	}
	a.photoMu.Unlock()
	if err != nil {
		handleError(w, r, err)
		return
	}
	a.ai.Confirm(r.Context(), entry.metricID)
	sendJSON(w, http.StatusOK, a.carJSON(r.Context(), car))
}

type studioHTTPError struct {
	status  int
	code    string
	message string
	field   string
}

func (e *studioHTTPError) Error() string { return e.message }

func (a *API) readStudioSource(r *http.Request, scope carRequestScope) (photopreview.Preview, error) {
	ct := strings.ToLower(r.Header.Get("Content-Type"))
	if strings.HasPrefix(ct, "multipart/form-data") {
		r.Body = http.MaxBytesReader(nil, r.Body, maxPhotoSize+(64<<10))
		if err := r.ParseMultipartForm(maxPhotoSize); err != nil {
			var tooLarge *http.MaxBytesError
			if errors.As(err, &tooLarge) {
				return photopreview.Preview{}, &studioHTTPError{http.StatusRequestEntityTooLarge, "photo_too_large", "Максимальный размер фотографии — 8 МБ.", "file"}
			}
			return photopreview.Preview{}, &studioHTTPError{http.StatusBadRequest, "invalid_photo", "Передайте фотографию в поле file.", "file"}
		}
		defer r.MultipartForm.RemoveAll()
		file, header, err := r.FormFile("file")
		if err != nil {
			return photopreview.Preview{}, &studioHTTPError{http.StatusBadRequest, "invalid_photo", "Добавьте файл фотографии.", "file"}
		}
		defer file.Close()
		if header.Size > maxPhotoSize {
			return photopreview.Preview{}, &studioHTTPError{http.StatusRequestEntityTooLarge, "photo_too_large", "Максимальный размер фотографии — 8 МБ.", "file"}
		}
		reader := bufio.NewReader(file)
		sample, err := reader.Peek(512)
		if err != nil && !errors.Is(err, io.EOF) {
			return photopreview.Preview{}, err
		}
		switch http.DetectContentType(sample) {
		case "image/jpeg", "image/png", "image/webp":
		default:
			return photopreview.Preview{}, &studioHTTPError{http.StatusUnsupportedMediaType, "invalid_photo", "Выберите фотографию в формате JPEG, PNG или WebP.", "file"}
		}
		data, err := io.ReadAll(io.LimitReader(reader, maxPhotoSize+1))
		if err != nil {
			return photopreview.Preview{}, err
		}
		if int64(len(data)) > maxPhotoSize {
			return photopreview.Preview{}, &studioHTTPError{http.StatusRequestEntityTooLarge, "photo_too_large", "Максимальный размер фотографии — 8 МБ.", "file"}
		}
		preview, err := photopreview.Make(r.Context(), bytes.NewReader(data), maxPhotoSize)
		if err != nil {
			return photopreview.Preview{}, &studioHTTPError{http.StatusUnprocessableEntity, "preview_unavailable", "Не удалось прочитать изображение.", "file"}
		}
		return preview, nil
	}

	// No uploaded file: use the car's existing uploaded photo.
	a.photoMu.RLock()
	storedPath, _, err := scope.repo.Photo(r.Context())
	var file io.ReadCloser
	var readerAt io.ReaderAt
	if err == nil && storedPath != nil {
		f, openErr := a.openCarPhoto(scope.CarScope, *storedPath)
		if openErr == nil {
			file = f
			readerAt = f
		} else {
			err = openErr
		}
	}
	a.photoMu.RUnlock()
	if errors.Is(err, os.ErrNotExist) || (err == nil && file == nil) {
		return photopreview.Preview{}, &studioHTTPError{http.StatusBadRequest, "photo_required", "Сначала загрузите фотографию автомобиля или выберите файл.", "file"}
	}
	if err != nil {
		return photopreview.Preview{}, err
	}
	defer file.Close()
	preview, err := photopreview.Make(r.Context(), readerAt, maxPhotoSize)
	if err != nil {
		return photopreview.Preview{}, &studioHTTPError{http.StatusUnprocessableEntity, "preview_unavailable", "Не удалось подготовить текущее фото автомобиля.", ""}
	}
	return preview, nil
}

// frameStudioCanvas trims transparent margins and places the car cutout onto
// the canonical 1220x555 transparent studio stage so every car matches StudioFloor.
func frameStudioCanvas(rawPNG []byte) ([]byte, error) {
	src, _, err := image.Decode(bytes.NewReader(rawPNG))
	if err != nil {
		return nil, err
	}
	b := src.Bounds()
	minX, minY := b.Max.X, b.Max.Y
	maxX, maxY := b.Min.X, b.Min.Y
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			_, _, _, a := src.At(x, y).RGBA()
			if a >= 16<<8 {
				if x < minX {
					minX = x
				}
				if y < minY {
					minY = y
				}
				if x+1 > maxX {
					maxX = x + 1
				}
				if y+1 > maxY {
					maxY = y + 1
				}
			}
		}
	}
	if minX >= maxX || minY >= maxY {
		return nil, errors.New("image is completely transparent")
	}

	cropW := maxX - minX
	cropH := maxY - minY
	scaleX := float64(studioFitMaxW) / float64(cropW)
	scaleY := float64(studioFitMaxH) / float64(cropH)
	scale := scaleX
	if scaleY < scale {
		scale = scaleY
	}
	dstW := max(1, int(float64(cropW)*scale+0.5))
	dstH := max(1, int(float64(cropH)*scale+0.5))
	offX := (studioCanvasW - dstW) / 2
	offY := studioFloorBaselineY - dstH
	if offY < 24 {
		offY = (studioCanvasH - dstH) / 2
	}

	canvas := image.NewNRGBA(image.Rect(0, 0, studioCanvasW, studioCanvasH))
	dstRect := image.Rect(offX, offY, offX+dstW, offY+dstH)
	srcRect := image.Rect(minX, minY, maxX, maxY)
	draw.CatmullRom.Scale(canvas, dstRect, src, srcRect, draw.Over, nil)

	var out bytes.Buffer
	enc := png.Encoder{CompressionLevel: png.DefaultCompression}
	if err := enc.Encode(&out, canvas); err != nil {
		return nil, err
	}
	if out.Len() > maxPhotoSize {
		return nil, errors.New("framed studio png exceeds size limit")
	}
	return out.Bytes(), nil
}

func (a *API) detectStudioLights(r *http.Request, framedPNG []byte) []domain.StudioLight {
	visionPNG, err := renderVisionGridPNG(framedPNG)
	if err != nil {
		return nil
	}
	ctx := r.Context()
	if deadline, ok := ctx.Deadline(); ok {
		deadline = deadline.Add(-4 * time.Second)
		if time.Until(deadline) <= 500*time.Millisecond {
			return nil
		}
		var cancel context.CancelFunc
		ctx, cancel = context.WithDeadline(ctx, deadline)
		defer cancel()
	}
	lights, err := a.ai.DetectStudioLights(ctx, aiScope(r), visionPNG)
	if err != nil {
		return nil
	}
	return sanitizeStudioLights(lights)
}

// renderVisionGridPNG composites the studio cutout onto a dark studio backdrop
// and overlays a labeled 100px coordinate grid so the vision model can read
// exact pixel centers on the 1220x555 stage. The returned image is only sent to
// Vision; the stored/previewed cover keeps the original transparent canvas.
func renderVisionGridPNG(framedPNG []byte) ([]byte, error) {
	src, _, err := image.Decode(bytes.NewReader(framedPNG))
	if err != nil {
		return nil, err
	}
	canvas := image.NewNRGBA(image.Rect(0, 0, studioCanvasW, studioCanvasH))
	stddraw.Draw(canvas, canvas.Bounds(), image.NewUniform(color.NRGBA{R: 0x0b, G: 0x10, B: 0x18, A: 0xff}), image.Point{}, stddraw.Src)
	srcBounds := src.Bounds()
	dstRect := image.Rect(0, 0, srcBounds.Dx(), srcBounds.Dy()).Intersect(canvas.Bounds())
	if !dstRect.Empty() {
		stddraw.Draw(canvas, dstRect, src, srcBounds.Min, stddraw.Over)
	}

	grid := color.NRGBA{R: 0x7d, G: 0xe3, B: 0xff, A: 0x55}
	label := color.NRGBA{R: 0xd8, G: 0xf4, B: 0xff, A: 0xdc}
	shadow := color.NRGBA{A: 0xb0}
	for x := 100; x <= 1200; x += 100 {
		for y := range studioCanvasH {
			blendOpaquePixel(canvas, x, y, grid)
		}
	}
	for y := 100; y <= 500; y += 100 {
		for x := range studioCanvasW {
			blendOpaquePixel(canvas, x, y, grid)
		}
	}

	const scale = 2
	for x := 100; x <= 1200; x += 100 {
		text := fmt.Sprintf("%d", x)
		width := pixelLabelWidth(text, scale)
		x0 := x - width/2
		if x0 < 2 {
			x0 = 2
		}
		if x0+width > studioCanvasW-2 {
			x0 = studioCanvasW - 2 - width
		}
		drawPixelLabel(canvas, text, x0+1, 5, shadow, scale)
		drawPixelLabel(canvas, text, x0, 4, label, scale)
	}
	for y := 100; y <= 500; y += 100 {
		text := fmt.Sprintf("%d", y)
		y0 := y - 5*scale/2
		drawPixelLabel(canvas, text, 5, y0+1, shadow, scale)
		drawPixelLabel(canvas, text, 4, y0, label, scale)
	}

	var out bytes.Buffer
	enc := png.Encoder{CompressionLevel: png.DefaultCompression}
	if err := enc.Encode(&out, canvas); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

var visionPixelFont = map[rune][5]string{
	'0': {"###", "# #", "# #", "# #", "###"},
	'1': {" # ", "## ", " # ", " # ", "###"},
	'2': {"###", "  #", "###", "#  ", "###"},
	'3': {"###", "  #", "###", "  #", "###"},
	'4': {"# #", "# #", "###", "  #", "  #"},
	'5': {"###", "#  ", "###", "  #", "###"},
	'6': {"###", "#  ", "###", "# #", "###"},
	'7': {"###", "  #", " # ", " # ", " # "},
	'8': {"###", "# #", "###", "# #", "###"},
	'9': {"###", "# #", "###", "  #", "###"},
}

func pixelLabelWidth(text string, scale int) int {
	chars := len([]rune(text))
	if chars == 0 {
		return 0
	}
	return (chars*3 + (chars - 1)) * scale
}

func drawPixelLabel(img *image.NRGBA, text string, x, y int, c color.NRGBA, scale int) {
	for i, ch := range []rune(text) {
		glyph, ok := visionPixelFont[ch]
		if !ok {
			continue
		}
		baseX := x + i*4*scale
		for row := range 5 {
			for col := range 3 {
				if glyph[row][col] != '#' {
					continue
				}
				for dy := range scale {
					for dx := range scale {
						blendOpaquePixel(img, baseX+col*scale+dx, y+row*scale+dy, c)
					}
				}
			}
		}
	}
}

// blendOpaquePixel alpha-blends c over an opaque pixel of img.
func blendOpaquePixel(img *image.NRGBA, x, y int, c color.NRGBA) {
	if x < 0 || y < 0 || x >= img.Rect.Dx() || y >= img.Rect.Dy() {
		return
	}
	sa := uint32(c.A)
	if sa == 0 {
		return
	}
	p := img.PixOffset(x, y)
	inv := 255 - sa
	img.Pix[p+0] = uint8((uint32(c.R)*sa + uint32(img.Pix[p+0])*inv) / 255)
	img.Pix[p+1] = uint8((uint32(c.G)*sa + uint32(img.Pix[p+1])*inv) / 255)
	img.Pix[p+2] = uint8((uint32(c.B)*sa + uint32(img.Pix[p+2])*inv) / 255)
	img.Pix[p+3] = 255
}

func sanitizeStudioLights(in []domain.StudioLight) []domain.StudioLight {
	var out []domain.StudioLight
	for _, l := range in {
		if l.X < 10 || l.X > studioCanvasW-10 || l.Y < 10 || l.Y > studioCanvasH-10 {
			continue
		}
		rx := l.RX
		if rx < 28 {
			rx = 28
		} else if rx > 160 {
			rx = 160
		}
		ry := l.RY
		if ry < 28 {
			ry = 28
		} else if ry > 120 {
			ry = 120
		}
		out = append(out, domain.StudioLight{X: l.X, Y: l.Y, RX: rx, RY: ry})
		if len(out) >= 4 {
			break
		}
	}
	return out
}
