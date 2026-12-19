package httpapi

import (
	"context"
	"errors"
	"io"
	"sync"

	"checkin/server/internal/photopreview"
)

const (
	maxCachedPreviewBytes = 512 << 10
	previewTimeout        = photopreview.Timeout
)

var (
	// Shared with photopreview.Make across covers, attachments, studio uploads,
	// workshop media and symptom reports.
	imageDecodeSlot       = photopreview.DecodeSlot
	errPreviewUnavailable = photopreview.ErrUnavailable
)

// Original upload names are immutable. Reserve a slot under photoMu, then
// release the file lock before decoding. A concurrent deletion can evict
// the slot immediately without a running decode putting it back.
type photoPreviews struct {
	mu    sync.Mutex
	slots [16]*photoPreview
	next  int
}

type photoPreview struct {
	name      string
	rendering chan struct{}
	image     imagePreview
	err       error
}

type imagePreview struct {
	data        []byte
	contentType string
}

func (p *photoPreviews) reserve(name string) *photoPreview {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, entry := range p.slots {
		if entry != nil && entry.name == name {
			return entry
		}
	}
	entry := &photoPreview{name: name, rendering: make(chan struct{}, 1)}
	p.slots[p.next] = entry
	p.next = (p.next + 1) % len(p.slots)
	return entry
}

func (p *photoPreviews) forget(name string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	for i, entry := range p.slots {
		if entry != nil && entry.name == name {
			p.slots[i] = nil
		}
	}
}

func (p *photoPreview) render(ctx context.Context, file io.ReaderAt) (imagePreview, error) {
	ctx, cancel := context.WithTimeout(ctx, previewTimeout)
	defer cancel()
	select {
	case p.rendering <- struct{}{}:
		defer func() { <-p.rendering }()
	case <-ctx.Done():
		return imagePreview{}, ctx.Err()
	}
	if p.image.data != nil || p.err != nil {
		return p.image, p.err
	}
	preview, err := makeImagePreview(ctx, file, maxPhotoSize)
	if errors.Is(err, errPreviewUnavailable) || (err == nil && len(preview.data) <= maxCachedPreviewBytes) {
		p.image, p.err = preview, err
	}
	return preview, err
}

type previewReader struct {
	ctx context.Context
	src io.Reader
}

func (r previewReader) Read(out []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.src.Read(out)
}

func makeImagePreview(ctx context.Context, file io.ReaderAt, byteLimit int64) (imagePreview, error) {
	preview, err := photopreview.Make(ctx, file, byteLimit)
	if err != nil {
		return imagePreview{}, err
	}
	return imagePreview{data: preview.Data, contentType: preview.ContentType}, nil
}
