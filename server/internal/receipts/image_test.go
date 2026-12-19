package receipts

import (
	"bytes"
	"encoding/binary"
	"errors"
	"hash/crc32"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"testing"
)

func TestValidateImageAcceptsValidFormats(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name string
		data []byte
	}{
		{name: "valid PNG", data: makeTestPNG(t, 64, 32)},
		{name: "valid JPEG", data: makeTestJPEG(t, 64, 32)},
		{name: "valid WebP VP8", data: makeTestWebPVP8(320, 240)},
		{name: "valid WebP VP8L", data: makeTestWebPVP8L(320, 240)},
		{name: "valid WebP VP8X", data: makeTestWebPVP8X(320, 240)},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if err := validateImage(tc.data); err != nil {
				t.Fatalf("validateImage(%s) unexpected error: %v", tc.name, err)
			}
		})
	}
}

func TestValidateImageRejectsUnsupportedCorruptAndOversize(t *testing.T) {
	t.Parallel()
	validPNG := makeTestPNG(t, 64, 32)
	validJPEG := makeTestJPEG(t, 64, 32)
	validWebP := makeTestWebPVP8L(120, 80)

	// Truncate JPEG right before SOS marker (0xFF 0xDA) so DecodeConfig succeeds but scan data is missing.
	sosIdx := bytes.Index(validJPEG, []byte{0xFF, 0xDA})
	if sosIdx <= 0 {
		t.Fatal("expected SOS marker in test JPEG")
	}
	jpegHeaderOnly := append([]byte(nil), validJPEG[:sosIdx]...)

	// Decompression bomb headers (tiny byte size, huge declared dimensions).
	hugeWidthPNG := makePNGWithHeaderDims(12000, 100)
	hugeAreaPNG := makePNGWithHeaderDims(8000, 8000) // 64M pixels > 40M
	hugeWebPVP8X := makeTestWebPVP8X(12000, 500)
	hugeAreaWebPVP8X := makeTestWebPVP8X(7000, 7000) // 49M pixels > 40M

	// VP8X without any image data subchunk.
	vp8xNoImage := make([]byte, 30)
	copy(vp8xNoImage[0:4], "RIFF")
	binary.LittleEndian.PutUint32(vp8xNoImage[4:8], uint32(len(vp8xNoImage)-8))
	copy(vp8xNoImage[8:12], "WEBP")
	copy(vp8xNoImage[12:16], "VP8X")
	binary.LittleEndian.PutUint32(vp8xNoImage[16:20], 10)
	vp8xNoImage[24] = 99
	vp8xNoImage[27] = 99

	// Corrupt VP8 start code.
	badVP8 := makeTestWebPVP8(100, 100)
	badVP8[23] = 0x00

	// Corrupt VP8L signature.
	badVP8L := makeTestWebPVP8L(100, 100)
	badVP8L[20] = 0x00

	cases := []struct {
		name string
		data []byte
	}{
		{name: "empty", data: nil},
		{name: "plain text", data: []byte("TOTAL 3200.00")},
		{name: "pdf document", data: []byte("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n")},
		{name: "gif image", data: []byte("GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;")},
		{name: "oversize bytes", data: make([]byte, maxImageBytes+1)},
		{name: "truncated PNG", data: validPNG[:40]},
		{name: "truncated JPEG header only", data: jpegHeaderOnly},
		{name: "truncated WebP", data: validWebP[:18]},
		{name: "WebP RIFF size exceeds buffer", data: validWebP[:len(validWebP)-2]},
		{name: "WebP VP8 bad start code", data: badVP8},
		{name: "WebP VP8L bad signature", data: badVP8L},
		{name: "WebP VP8X missing image chunk", data: vp8xNoImage},
		{name: "PNG width exceeds limit", data: hugeWidthPNG},
		{name: "PNG pixel area exceeds limit", data: hugeAreaPNG},
		{name: "WebP width exceeds limit", data: hugeWebPVP8X},
		{name: "WebP pixel area exceeds limit", data: hugeAreaWebPVP8X},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := validateImage(tc.data)
			if !errors.Is(err, ErrInvalidImage) {
				t.Fatalf("validateImage(%s) = %v, want ErrInvalidImage", tc.name, err)
			}
		})
	}
}

func makeTestPNG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.White)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode png: %v", err)
	}
	return buf.Bytes()
}

func makeTestJPEG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.White)
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 85}); err != nil {
		t.Fatalf("encode jpeg: %v", err)
	}
	return buf.Bytes()
}

func makePNGWithHeaderDims(w, h uint32) []byte {
	var buf bytes.Buffer
	buf.Write([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1A, '\n'})
	writeChunk := func(tag string, payload []byte) {
		var lenBuf [4]byte
		binary.BigEndian.PutUint32(lenBuf[:], uint32(len(payload)))
		buf.Write(lenBuf[:])
		buf.WriteString(tag)
		buf.Write(payload)
		crc := crc32.NewIEEE()
		_, _ = crc.Write([]byte(tag))
		_, _ = crc.Write(payload)
		var crcBuf [4]byte
		binary.BigEndian.PutUint32(crcBuf[:], crc.Sum32())
		buf.Write(crcBuf[:])
	}
	var ihdr [13]byte
	binary.BigEndian.PutUint32(ihdr[0:4], w)
	binary.BigEndian.PutUint32(ihdr[4:8], h)
	ihdr[8] = 8 // bit depth
	ihdr[9] = 2 // RGB
	writeChunk("IHDR", ihdr[:])
	writeChunk("IDAT", []byte{0x78, 0x9C, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01})
	writeChunk("IEND", nil)
	return buf.Bytes()
}

func makeTestWebPVP8(w, h uint16) []byte {
	vp8Payload := make([]byte, 12)
	vp8Payload[0] = 0x10 // keyframe (bit 0 == 0)
	vp8Payload[3] = 0x9D
	vp8Payload[4] = 0x01
	vp8Payload[5] = 0x2A
	binary.LittleEndian.PutUint16(vp8Payload[6:8], w&0x3FFF)
	binary.LittleEndian.PutUint16(vp8Payload[8:10], h&0x3FFF)
	return wrapWebP("VP8 ", vp8Payload)
}

func makeTestWebPVP8L(w, h uint32) []byte {
	vp8lPayload := make([]byte, 8)
	vp8lPayload[0] = 0x2F
	bits := ((w - 1) & 0x3FFF) | (((h - 1) & 0x3FFF) << 14)
	binary.LittleEndian.PutUint32(vp8lPayload[1:5], bits)
	return wrapWebP("VP8L", vp8lPayload)
}

func makeTestWebPVP8X(w, h uint32) []byte {
	var body bytes.Buffer
	body.WriteString("WEBP")
	// VP8X header chunk
	body.WriteString("VP8X")
	var sizeBuf [4]byte
	binary.LittleEndian.PutUint32(sizeBuf[:], 10)
	body.Write(sizeBuf[:])
	vp8x := make([]byte, 10)
	wMinus1 := w - 1
	hMinus1 := h - 1
	vp8x[4] = byte(wMinus1)
	vp8x[5] = byte(wMinus1 >> 8)
	vp8x[6] = byte(wMinus1 >> 16)
	vp8x[7] = byte(hMinus1)
	vp8x[8] = byte(hMinus1 >> 8)
	vp8x[9] = byte(hMinus1 >> 16)
	body.Write(vp8x)
	// Minimal VP8L subchunk
	vp8l := make([]byte, 8)
	vp8l[0] = 0x2F
	binary.LittleEndian.PutUint32(vp8l[1:5], uint32(wMinus1&0x3fff)|uint32(hMinus1&0x3fff)<<14)
	body.WriteString("VP8L")
	binary.LittleEndian.PutUint32(sizeBuf[:], uint32(len(vp8l)))
	body.Write(sizeBuf[:])
	body.Write(vp8l)

	var out bytes.Buffer
	out.WriteString("RIFF")
	binary.LittleEndian.PutUint32(sizeBuf[:], uint32(body.Len()))
	out.Write(sizeBuf[:])
	out.Write(body.Bytes())
	return out.Bytes()
}

func wrapWebP(tag string, payload []byte) []byte {
	var body bytes.Buffer
	body.WriteString("WEBP")
	body.WriteString(tag)
	var sizeBuf [4]byte
	binary.LittleEndian.PutUint32(sizeBuf[:], uint32(len(payload)))
	body.Write(sizeBuf[:])
	body.Write(payload)
	if len(payload)%2 == 1 {
		body.WriteByte(0)
	}
	var out bytes.Buffer
	out.WriteString("RIFF")
	binary.LittleEndian.PutUint32(sizeBuf[:], uint32(body.Len()))
	out.Write(sizeBuf[:])
	out.Write(body.Bytes())
	return out.Bytes()
}
