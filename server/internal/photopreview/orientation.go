package photopreview

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/draw"

	"golang.org/x/image/riff"
)

func photoOrientation(format string, data []byte) uint16 {
	switch format {
	case "jpeg":
		return exifOrientation(jpegEXIF(data))
	case "png":
		return exifOrientation(pngEXIF(data))
	case "webp":
		return exifOrientation(webpEXIF(data))
	}
	return 0
}

// EXIF values 5–8 transpose the axes after any source-axis reflections.
func orientPreview(src image.Image, orientation uint16) *image.NRGBA {
	b := src.Bounds()
	pixels, _ := src.(*image.NRGBA)
	if orientation < 2 || orientation > 8 {
		if pixels != nil {
			return pixels
		}
		dst := image.NewNRGBA(b)
		draw.Draw(dst, b, src, b.Min, draw.Src)
		return dst
	}
	// Convert decoded JPEG pixels directly into the rotated buffer.
	rgba, _ := src.(image.RGBA64Image)
	w, h := b.Dx(), b.Dy()
	size := b.Size()
	transpose := orientation >= 5
	if transpose {
		size.X, size.Y = size.Y, size.X
	}
	flipX := orientation == 2 || orientation == 3 || orientation == 7 || orientation == 8
	flipY := orientation == 3 || orientation == 4 || orientation == 6 || orientation == 7
	dst := image.NewNRGBA(image.Rectangle{Max: size})
	for y := range h {
		for x := range w {
			u, v := x, y
			if flipX {
				u = w - 1 - x
			}
			if flipY {
				v = h - 1 - y
			}
			if transpose {
				u, v = v, u
			}
			sx, sy := b.Min.X+x, b.Min.Y+y
			switch {
			case pixels != nil:
				dst.SetNRGBA(u, v, pixels.NRGBAAt(sx, sy))
			case rgba != nil:
				dst.SetRGBA64(u, v, rgba.RGBA64At(sx, sy))
			default:
				dst.Set(u, v, src.At(sx, sy))
			}
		}
	}
	return dst
}

// JPEG APP1 can also carry XMP. Stop before the compressed scan data.
func jpegEXIF(data []byte) []byte {
	if !bytes.HasPrefix(data, []byte{0xff, 0xd8}) {
		return nil
	}
	for data = data[2:]; len(data) >= 2 && data[0] == 0xff; {
		if data[1] == 0xff {
			data = data[1:]
			continue
		}
		marker := data[1]
		data = data[2:]
		switch marker {
		case 0xda, 0xd9:
			return nil
		case 0x01, 0xd0, 0xd1, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7:
			continue
		}
		if len(data) < 2 {
			return nil
		}
		n := int(binary.BigEndian.Uint16(data))
		if n < 2 || n > len(data) {
			return nil
		}
		if marker == 0xe1 && bytes.HasPrefix(data[2:n], []byte("Exif\x00\x00")) {
			return data[2:n]
		}
		data = data[n:]
	}
	return nil
}

func pngEXIF(data []byte) []byte {
	if len(data) < 8 {
		return nil
	}
	for data = data[8:]; len(data) >= 12; {
		size := binary.BigEndian.Uint32(data[:4])
		if size > uint32(len(data)-12) {
			break
		}
		switch string(data[4:8]) {
		case "eXIf":
			return data[8 : 8+int(size)]
		case "IEND":
			return nil
		}
		data = data[12+int(size):]
	}
	return nil
}

func webpEXIF(data []byte) []byte {
	input := bytes.NewReader(data)
	form, chunks, err := riff.NewReader(input)
	if err != nil || string(form[:]) != "WEBP" {
		return nil
	}
	for {
		id, size, _, err := chunks.Next()
		if err != nil || size > uint32(input.Len()) {
			return nil
		}
		if string(id[:]) == "EXIF" {
			offset := len(data) - input.Len()
			return data[offset : offset+int(size)]
		}
	}
}

func exifOrientation(data []byte) uint16 {
	data = bytes.TrimPrefix(data, []byte("Exif\x00\x00"))
	if len(data) < 8 {
		return 0
	}
	var order binary.ByteOrder
	switch string(data[:4]) {
	case "II*\x00":
		order = binary.LittleEndian
	case "MM\x00*":
		order = binary.BigEndian
	default:
		return 0
	}
	offset := order.Uint32(data[4:8])
	if offset < 8 || offset > uint32(len(data)-2) {
		return 0
	}
	dir := data[offset:]
	count := int(order.Uint16(dir[:2]))
	dir = dir[2:]
	for range min(count, len(dir)/12) {
		entry := dir[:12]
		if order.Uint16(entry[:2]) == 0x0112 && order.Uint16(entry[2:4]) == 3 && order.Uint32(entry[4:8]) == 1 {
			return order.Uint16(entry[8:10])
		}
		dir = dir[12:]
	}
	return 0
}
