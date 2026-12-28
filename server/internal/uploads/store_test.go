package uploads

import "testing"

func TestExtensionForSymptomMedia(t *testing.T) {
	cases := map[string]string{
		"audio/mpeg":      ".mp3",
		"audio/mp4":       ".m4a",
		"audio/ogg":       ".ogg",
		"audio/webm":      ".webm",
		"audio/wav":       ".wav",
		"video/mp4":       ".mp4",
		"video/webm":      ".webm",
		"video/quicktime": ".mov",
		"image/jpeg":      ".jpg",
		"image/png":       ".png",
		"image/webp":      ".webp",
	}
	for contentType, want := range cases {
		if got := ExtensionForContentType(contentType); got != want {
			t.Errorf("ExtensionForContentType(%q) = %q, want %q", contentType, got, want)
		}
	}
	if got := ExtensionForContentType("text/html"); got != "" {
		t.Fatalf("unsupported extension = %q", got)
	}
}
