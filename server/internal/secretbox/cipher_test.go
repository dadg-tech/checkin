package secretbox_test

import (
	"bytes"
	"encoding/base64"
	"errors"
	"reflect"
	"strings"
	"testing"

	"checkin/server/internal/secretbox"
	"checkin/server/internal/telemetry"
	"checkin/server/internal/webhooks"
)

func TestCipherOpensLegacyEnvelopes(t *testing.T) {
	t.Parallel()
	key := []byte("0123456789abcdef0123456789abcdef")
	box, err := secretbox.NewCipher(key)
	if err != nil {
		t.Fatal(err)
	}

	// These fixtures were sealed by the webhook and telemetry ciphers before extraction.
	const webhookBlob = "v1.YyWsFyT_kj9WKnubb2e5tTvZR4a1N0_VO9XsbiwE-k0T7QS8iVZk6L0SX8yjk9ZS"
	const telemetryBlob = "v1.Yh0sQ7Y8xKmcSrju4f6_zIWnoMofdjs6GOFRMUAEBFCtlFbvFT_txM-Mu0vqT2Sh5YlPlSv_5iBot9-Gf86sgoeZpWgJ"
	const webhookSecret = "whsec_legacy_fixture"
	for _, fixture := range []struct {
		blob string
		want string
	}{
		{webhookBlob, webhookSecret},
		{telemetryBlob, `{"device_id":"42","token":"legacy-token"}`},
	} {
		got, err := box.Open(fixture.blob)
		if err != nil || string(got) != fixture.want {
			t.Fatalf("legacy open = %q, %v, want %q", got, err, fixture.want)
		}
	}

	webhookCipher, err := webhooks.NewCipher(key)
	if err != nil {
		t.Fatal(err)
	}
	if got, err := webhookCipher.Open(webhookBlob); err != nil || got != webhookSecret {
		t.Fatalf("webhook open = %q, %v", got, err)
	}
	telemetryCipher, err := telemetry.NewCipher(key)
	if err != nil {
		t.Fatal(err)
	}
	want := telemetry.Credentials{"device_id": "42", "token": "legacy-token"}
	if got, err := telemetryCipher.Open(telemetryBlob); err != nil || !reflect.DeepEqual(got, want) {
		t.Fatalf("telemetry open = %v, %v", got, err)
	}
}

func TestCipherRoundTrip(t *testing.T) {
	t.Parallel()
	box, err := secretbox.NewCipher(bytes.Repeat([]byte{0xff}, 32))
	if err != nil {
		t.Fatal(err)
	}
	for _, plain := range [][]byte{nil, {0x00, 0xff, 0xfe}} {
		blob, err := box.Seal(plain)
		if err != nil {
			t.Fatal(err)
		}
		encoded, ok := strings.CutPrefix(blob, "v1.")
		raw, err := base64.RawURLEncoding.DecodeString(encoded)
		if !ok || err != nil || len(raw) != 12+len(plain)+16 {
			t.Fatalf("unexpected envelope %q: %v", blob, err)
		}
		if got, err := box.Open(blob); err != nil || !bytes.Equal(got, plain) {
			t.Fatalf("Open = %x, %v, want %x", got, err, plain)
		}
		raw[len(raw)-1] ^= 1
		if _, err := box.Open("v1." + base64.RawURLEncoding.EncodeToString(raw)); !errors.Is(err, secretbox.ErrCiphertextInvalid) {
			t.Fatalf("tampered Open = %v, want ErrCiphertextInvalid", err)
		}
	}
}

func TestParseKey(t *testing.T) {
	t.Parallel()
	key := bytes.Repeat([]byte{0xff}, 32)
	for _, encoding := range []*base64.Encoding{base64.StdEncoding, base64.RawStdEncoding, base64.RawURLEncoding} {
		if got, err := secretbox.ParseKey(encoding.EncodeToString(key)); err != nil || got == nil {
			t.Fatalf("ParseKey = %v, %v", got, err)
		}
	}
	if got, err := secretbox.ParseKey(" "); err != nil || got != nil {
		t.Fatalf("ParseKey blank = %v, %v", got, err)
	}
	for _, spec := range []string{"invalid", strings.Repeat("/", 43) + "="} {
		if _, err := secretbox.ParseKey(spec); !errors.Is(err, secretbox.ErrInvalidKey) {
			t.Fatalf("ParseKey(%q) = %v, want ErrInvalidKey", spec, err)
		}
	}
}
