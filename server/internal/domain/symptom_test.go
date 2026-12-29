package domain

import "testing"

func TestValidateSymptomContext(t *testing.T) {
	valid := Symptom{
		Date: "2026-12-28", Note: "Стук на холодную", AmbientTempC: new(-12),
		DrivingConditions: []DrivingCondition{DrivingColdStart, DrivingBumps},
	}
	if err := ValidateSymptom(valid); err != nil {
		t.Fatalf("valid symptom rejected: %v", err)
	}
	cases := []struct {
		name  string
		edit  func(*Symptom)
		field string
	}{
		{"temperature too low", func(s *Symptom) { s.AmbientTempC = new(-101) }, "ambientTempC"},
		{"temperature too high", func(s *Symptom) { s.AmbientTempC = new(101) }, "ambientTempC"},
		{"unknown condition", func(s *Symptom) { s.DrivingConditions = []DrivingCondition{"drift"} }, "drivingConditions"},
		{"zero odometer", func(s *Symptom) { s.OdometerKm = new(int64(0)) }, "odometerKm"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			entry := valid
			entry.DrivingConditions = append([]DrivingCondition{}, valid.DrivingConditions...)
			tc.edit(&entry)
			err := ValidateSymptom(entry)
			if err == nil {
				t.Fatal("expected validation error")
			}
			validation, ok := err.(*ValidationError)
			if !ok || validation.Field != tc.field {
				t.Fatalf("error = %v, want field %s", err, tc.field)
			}
		})
	}
}

func TestSymptomMediaType(t *testing.T) {
	mp4Box := func(size byte, brand string, compatible ...string) []byte {
		data := []byte{0, 0, 0, size, 'f', 't', 'y', 'p'}
		data = append(data, []byte(brand)...)
		data = append(data, 0, 0, 0, 0)
		for _, c := range compatible {
			data = append(data, []byte(c)...)
		}
		return data
	}
	cases := []struct {
		name      string
		data      []byte
		videoNote bool
		wantType  string
		wantExt   string
	}{
		{"jpeg", []byte{0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0}, false, "image/jpeg", ".jpg"},
		{"png", []byte{0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a}, false, "image/png", ".png"},
		{"webp", []byte("RIFF\x24\x00\x00\x00WEBPVP8 "), false, "image/webp", ".webp"},
		{"mp3 id3", []byte("ID3\x03\x00\x00\x00\x00\x00\x00"), false, "audio/mpeg", ".mp3"},
		{"mp3 frame", []byte{0xff, 0xfb, 0x90, 0x64}, false, "audio/mpeg", ".mp3"},
		{"ogg", []byte("OggS\x00\x02"), false, "audio/ogg", ".ogg"},
		{"wav", []byte("RIFF\x24\x00\x00\x00WAVEfmt "), false, "audio/wav", ".wav"},
		{"m4a major brand", mp4Box(16, "M4A "), false, "audio/mp4", ".m4a"},
		{"m4a major brand video note rejected", mp4Box(16, "M4A "), true, "", ""},
		{"mp4 major brand audio note", mp4Box(16, "mp42"), false, "audio/mp4", ".m4a"},
		{"mp4 major brand video note", mp4Box(16, "mp42"), true, "video/mp4", ".mp4"},
		{"mp4 compatible brand audio note", mp4Box(20, "isom", "mp42"), false, "audio/mp4", ".m4a"},
		{"mp4 compatible brand video note", mp4Box(20, "isom", "mp42"), true, "video/mp4", ".mp4"},
		{"html rejected", []byte("<html><script>alert(1)</script>"), false, "", ""},
		{"html rejected video note", []byte("<html><script>alert(1)</script>"), true, "", ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			gotType, gotExt := SymptomMediaType(tc.data, tc.videoNote)
			if gotType != tc.wantType || gotExt != tc.wantExt {
				t.Fatalf("got %q %q, want %q %q", gotType, gotExt, tc.wantType, tc.wantExt)
			}
		})
	}
}

func TestSymptomAttachmentMediaType(t *testing.T) {
	ebml := []byte{0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01}
	webmAudio := append(append([]byte{}, ebml...), []byte("webm")...)
	webmAudio = append(webmAudio, []byte("A_OPUS")...)
	webmVideo := append(append([]byte{}, ebml...), []byte("webm")...)
	webmVideo = append(webmVideo, []byte("V_VP9")...)
	webmAV := append(append([]byte{}, ebml...), []byte("webm")...)
	webmAV = append(webmAV, []byte("V_VP9A_OPUS")...)
	webmNoDocType := append(append([]byte{}, ebml...), []byte("A_OPUS")...)
	mp4 := func(brand string) []byte {
		return []byte{0, 0, 0, 24, 'f', 't', 'y', 'p', brand[0], brand[1], brand[2], brand[3], 0, 0, 0, 0}
	}
	cases := []struct {
		name     string
		data     []byte
		hint     string
		wantKind string
		wantType string
		wantExt  string
	}{
		{"jpeg", []byte{0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0}, "", "photo", "image/jpeg", ".jpg"},
		{"png", []byte{0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a}, "", "photo", "image/png", ".png"},
		{"webp", []byte("RIFF\x24\x00\x00\x00WEBPVP8 "), "", "photo", "image/webp", ".webp"},
		{"mp3 id3", []byte("ID3\x03\x00\x00\x00\x00\x00\x00"), "", "audio", "audio/mpeg", ".mp3"},
		{"mp3 frame", []byte{0xff, 0xfb, 0x90, 0x64}, "", "audio", "audio/mpeg", ".mp3"},
		{"ogg", []byte("OggS\x00\x02"), "", "audio", "audio/ogg", ".ogg"},
		{"wav", []byte("RIFF\x24\x00\x00\x00WAVEfmt "), "", "audio", "audio/wav", ".wav"},
		{"m4a", mp4("M4A "), "", "audio", "audio/mp4", ".m4a"},
		{"mp4 audio hint", mp4("isom"), "audio/mp4", "audio", "audio/mp4", ".m4a"},
		{"mp4 video", mp4("isom"), "", "video", "video/mp4", ".mp4"},
		{"mp4 mp42", mp4("mp42"), "", "video", "video/mp4", ".mp4"},
		{"quicktime", mp4("qt  "), "", "video", "video/quicktime", ".mov"},
		{"webm audio", webmAudio, "", "audio", "audio/webm", ".webm"},
		{"webm video", webmVideo, "", "video", "video/webm", ".webm"},
		{"webm vp9 opus video wins", webmAV, "audio/webm", "video", "video/webm", ".webm"},
		{"webm missing doctype rejected", webmNoDocType, "video/webm", "", "", ""},
		{"unrecognized ftyp rejected", mp4("avif"), "video/mp4", "", "", ""},
		{"html rejected", []byte("<html><script>alert(1)</script>"), "", "", "", ""},
		{"empty rejected", nil, "audio/mpeg", "", "", ""},
		{"unknown container rejected", []byte("not a media file"), "audio/mpeg", "", "", ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			kind, contentType, ext := SymptomAttachmentMediaType(tc.data, tc.hint)
			if kind != tc.wantKind || contentType != tc.wantType || ext != tc.wantExt {
				t.Fatalf("got %q %q %q, want %q %q %q", kind, contentType, ext, tc.wantKind, tc.wantType, tc.wantExt)
			}
		})
	}
}

func TestValidateSymptomAttachment(t *testing.T) {
	digest := make([]byte, 32)
	valid := SymptomAttachment{MediaKind: "audio", ContentType: "audio/webm", SizeBytes: 12, FileDigest: digest, DurationSec: new(3.5)}
	if err := ValidateSymptomAttachment(valid); err != nil {
		t.Fatalf("valid attachment rejected: %v", err)
	}
	bad := valid
	bad.MediaKind = "video"
	if err := ValidateSymptomAttachment(bad); err == nil {
		t.Fatal("mismatched media kind accepted")
	}
	bad = valid
	bad.SizeBytes = MaxAttachmentBytes + 1
	if err := ValidateSymptomAttachment(bad); err == nil {
		t.Fatal("oversized attachment accepted")
	}
	bad = valid
	bad.DurationSec = new(-1.0)
	if err := ValidateSymptomAttachment(bad); err == nil {
		t.Fatal("negative duration accepted")
	}
}
