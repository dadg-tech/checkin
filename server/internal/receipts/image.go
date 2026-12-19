package receipts

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"image"
	"image/jpeg"
	"image/png"
	"net/http"

	"checkin/server/internal/domain"
	"golang.org/x/image/webp"
)

const (
	maxImageBytes     = domain.MaxAttachmentBytes
	maxImageDimension = 10000
	maxImagePixels    = 40_000_000
)

func validateImage(data []byte) error {
	_, err := inspectImage(data)
	return err
}

func inspectImage(data []byte) (string, error) {
	if len(data) == 0 {
		return "", fmt.Errorf("%w: empty image", ErrInvalidImage)
	}
	if len(data) > maxImageBytes {
		return "", fmt.Errorf("%w: image exceeds %d bytes", ErrInvalidImage, maxImageBytes)
	}

	contentType := http.DetectContentType(data)
	var (
		width, height int
		err           error
	)
	switch contentType {
	case "image/jpeg":
		width, height, err = inspectJPEG(data)
	case "image/png":
		width, height, err = inspectPNG(data)
	case "image/webp":
		width, height, err = inspectWebP(data)
	default:
		return "", fmt.Errorf("%w: unsupported content type %q", ErrInvalidImage, contentType)
	}
	if err != nil {
		return "", fmt.Errorf("%w: %v", ErrInvalidImage, err)
	}
	if width <= 0 || height <= 0 {
		return "", fmt.Errorf("%w: non-positive dimensions %dx%d", ErrInvalidImage, width, height)
	}
	if width > maxImageDimension || height > maxImageDimension {
		return "", fmt.Errorf("%w: dimensions %dx%d exceed max %d", ErrInvalidImage, width, height, maxImageDimension)
	}
	if int64(width)*int64(height) > maxImagePixels {
		return "", fmt.Errorf("%w: pixel count %d exceeds max %d", ErrInvalidImage, int64(width)*int64(height), maxImagePixels)
	}
	return contentType, nil
}

func decodeImage(contentType string, data []byte) (image.Image, error) {
	r := bytes.NewReader(data)
	var (
		img image.Image
		err error
	)
	switch contentType {
	case "image/jpeg":
		img, err = jpeg.Decode(r)
	case "image/png":
		img, err = png.Decode(r)
	case "image/webp":
		img, err = webp.Decode(r)
	default:
		return nil, fmt.Errorf("%w: unsupported content type %q", ErrInvalidImage, contentType)
	}
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidImage, err)
	}
	return img, nil
}

func inspectJPEG(data []byte) (int, int, error) {
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return 0, 0, err
	}
	if err := verifyJPEGHasScan(data); err != nil {
		return 0, 0, err
	}
	return cfg.Width, cfg.Height, nil
}

func verifyJPEGHasScan(data []byte) error {
	if len(data) < 4 || data[0] != 0xFF || data[1] != 0xD8 {
		return fmt.Errorf("missing JPEG SOI marker")
	}
	i := 2
	for i < len(data) {
		if data[i] != 0xFF {
			return fmt.Errorf("corrupt JPEG marker framing")
		}
		for i < len(data) && data[i] == 0xFF {
			i++
		}
		if i >= len(data) {
			return fmt.Errorf("truncated JPEG marker")
		}
		marker := data[i]
		i++
		switch {
		case marker == 0x00 || marker == 0x01 || marker == 0xD8 || (marker >= 0xD0 && marker <= 0xD7):
			continue
		case marker == 0xD9:
			return fmt.Errorf("JPEG ended before scan data")
		case marker == 0xDA: // Start of Scan
			if i+2 > len(data) {
				return fmt.Errorf("truncated JPEG SOS segment")
			}
			segLen := int(binary.BigEndian.Uint16(data[i : i+2]))
			if segLen < 2 || i+segLen >= len(data) {
				return fmt.Errorf("truncated JPEG scan payload")
			}
			return nil
		default:
			if i+2 > len(data) {
				return fmt.Errorf("truncated JPEG segment length")
			}
			segLen := int(binary.BigEndian.Uint16(data[i : i+2]))
			if segLen < 2 || i+segLen > len(data) {
				return fmt.Errorf("truncated JPEG segment payload")
			}
			i += segLen
		}
	}
	return fmt.Errorf("JPEG missing SOS marker")
}

func inspectPNG(data []byte) (int, int, error) {
	cfg, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return 0, 0, err
	}
	if err := verifyPNGChunks(data); err != nil {
		return 0, 0, err
	}
	return cfg.Width, cfg.Height, nil
}

func verifyPNGChunks(data []byte) error {
	const pngSigLen = 8
	if len(data) < pngSigLen {
		return fmt.Errorf("truncated PNG")
	}
	offset := int64(pngSigLen)
	total := int64(len(data))
	seenIDAT := false
	for offset < total {
		if offset+12 > total {
			return fmt.Errorf("truncated PNG chunk header")
		}
		chunkLen := int64(binary.BigEndian.Uint32(data[offset : offset+4]))
		if chunkLen > 0x7FFFFFFF {
			return fmt.Errorf("invalid PNG chunk length")
		}
		chunkType := string(data[offset+4 : offset+8])
		nextOffset := offset + 12 + chunkLen
		if nextOffset > total {
			return fmt.Errorf("truncated PNG %s chunk", chunkType)
		}
		switch chunkType {
		case "IDAT":
			if chunkLen > 0 {
				seenIDAT = true
			}
		case "IEND":
			if chunkLen != 0 {
				return fmt.Errorf("invalid PNG IEND length")
			}
			if !seenIDAT {
				return fmt.Errorf("PNG missing IDAT chunk")
			}
			return nil
		}
		offset = nextOffset
	}
	return fmt.Errorf("PNG missing IEND chunk")
}

// inspectWebP parses the RFC 9649 WebP container header and extracts canvas dimensions.
func inspectWebP(data []byte) (int, int, error) {
	if len(data) < 20 {
		return 0, 0, fmt.Errorf("truncated WebP header")
	}
	if string(data[0:4]) != "RIFF" || string(data[8:12]) != "WEBP" {
		return 0, 0, fmt.Errorf("invalid WebP signature")
	}
	riffSize := int64(binary.LittleEndian.Uint32(data[4:8]))
	if riffSize < 12 {
		return 0, 0, fmt.Errorf("invalid WebP RIFF size")
	}
	riffEnd := 8 + riffSize
	if riffEnd > int64(len(data)) {
		return 0, 0, fmt.Errorf("truncated WebP RIFF payload")
	}

	firstTag := string(data[12:16])
	firstSize := int64(binary.LittleEndian.Uint32(data[16:20]))
	if 20+firstSize > riffEnd {
		return 0, 0, fmt.Errorf("truncated WebP %s chunk", firstTag)
	}
	payload := data[20 : 20+firstSize]

	if firstTag != "VP8X" {
		return inspectWebPFrame(firstTag, payload)
	}
	if len(payload) != 10 {
		return 0, 0, fmt.Errorf("invalid WebP VP8X chunk size")
	}
	if payload[0]&0x02 != 0 {
		return 0, 0, fmt.Errorf("animated WebP is not a photo")
	}
	w := (int(payload[4]) | int(payload[5])<<8 | int(payload[6])<<16) + 1
	h := (int(payload[7]) | int(payload[8])<<8 | int(payload[9])<<16) + 1
	offset := 20 + firstSize + (firstSize & 1)
	foundFrame := false
	for offset < riffEnd {
		if offset+8 > riffEnd {
			return 0, 0, fmt.Errorf("truncated WebP subchunk header")
		}
		tag := string(data[offset : offset+4])
		size := int64(binary.LittleEndian.Uint32(data[offset+4 : offset+8]))
		next := offset + 8 + size
		if next > riffEnd {
			return 0, 0, fmt.Errorf("truncated WebP %s subchunk", tag)
		}
		switch tag {
		case "ANIM", "ANMF":
			return 0, 0, fmt.Errorf("animated WebP is not a photo")
		case "VP8 ", "VP8L":
			frameW, frameH, err := inspectWebPFrame(tag, data[offset+8:next])
			if err != nil {
				return 0, 0, err
			}
			if foundFrame || frameW != w || frameH != h {
				return 0, 0, fmt.Errorf("inconsistent WebP image frame")
			}
			foundFrame = true
		}
		offset = next + (size & 1)
	}
	if !foundFrame {
		return 0, 0, fmt.Errorf("WebP VP8X missing image data chunk")
	}
	return w, h, nil
}

func inspectWebPFrame(tag string, payload []byte) (int, int, error) {
	switch tag {
	case "VP8 ":
		if len(payload) < 10 {
			return 0, 0, fmt.Errorf("truncated WebP VP8 header")
		}
		if payload[0]&1 != 0 {
			return 0, 0, fmt.Errorf("WebP VP8 frame is not a keyframe")
		}
		if payload[3] != 0x9D || payload[4] != 0x01 || payload[5] != 0x2A {
			return 0, 0, fmt.Errorf("invalid WebP VP8 start code")
		}
		w := int(binary.LittleEndian.Uint16(payload[6:8]) & 0x3FFF)
		h := int(binary.LittleEndian.Uint16(payload[8:10]) & 0x3FFF)
		return w, h, nil

	case "VP8L":
		if len(payload) < 5 {
			return 0, 0, fmt.Errorf("truncated WebP VP8L header")
		}
		if payload[0] != 0x2F {
			return 0, 0, fmt.Errorf("invalid WebP VP8L signature")
		}
		bits := binary.LittleEndian.Uint32(payload[1:5])
		if bits>>29 != 0 {
			return 0, 0, fmt.Errorf("unsupported WebP VP8L version")
		}
		w := int(bits&0x3FFF) + 1
		h := int((bits>>14)&0x3FFF) + 1
		return w, h, nil

	default:
		return 0, 0, fmt.Errorf("unsupported WebP chunk %q", tag)
	}
}
