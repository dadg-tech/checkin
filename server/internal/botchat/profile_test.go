package botchat

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/go-telegram/bot"
)

func TestSyncProfileCallsTelegramAPI(t *testing.T) {
	t.Parallel()
	var (
		mu            sync.Mutex
		endpoints     = map[string]bool{}
		receivedPhoto []byte
		receivedMenu  string
	)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		endpoint := strings.TrimPrefix(r.URL.Path, "/botTEST_TOKEN/")
		if err := r.ParseMultipartForm(16 << 20); err != nil {
			t.Errorf("parse multipart for %s: %v", endpoint, err)
			http.Error(w, "bad form", http.StatusBadRequest)
			return
		}

		mu.Lock()
		endpoints[endpoint] = true
		switch endpoint {
		case "setMyProfilePhoto":
			f, _, err := r.FormFile("avatar.jpg")
			if err != nil {
				t.Errorf("missing avatar.jpg multipart file: %v", err)
			} else {
				receivedPhoto, _ = io.ReadAll(f)
				_ = f.Close()
			}
		case "setChatMenuButton":
			receivedMenu = r.FormValue("menu_button")
		}
		mu.Unlock()

		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true,"result":true}`))
	}))
	defer srv.Close()

	tgBot, err := bot.New("TEST_TOKEN", bot.WithSkipGetMe(), bot.WithServerURL(srv.URL))
	if err != nil {
		t.Fatalf("bot.New: %v", err)
	}
	profile, err := DefaultBotProfile("https://garage.example")
	if err != nil {
		t.Fatalf("DefaultBotProfile: %v", err)
	}
	if err := profile.Validate(); err != nil {
		t.Fatalf("Validate: %v", err)
	}

	report, err := SyncProfile(context.Background(), tgBot, profile, SyncProfileOptions{})
	if err != nil {
		t.Fatalf("SyncProfile: %v", err)
	}
	if !report.NameSynced || !report.ShortDescriptionSynced || !report.DescriptionSynced ||
		!report.PhotoSynced || !report.MenuButtonSynced || !report.SettingsSynced || len(report.Warnings) != 0 {
		t.Fatalf("unexpected report: %+v", report)
	}
	if len(endpoints) != 6 {
		t.Fatalf("expected 6 Telegram API endpoints called, got %v", endpoints)
	}
	if !bytes.Equal(receivedPhoto, profile.AvatarJPEG) {
		t.Fatalf("uploaded avatar mismatch: got %d bytes, want %d", len(receivedPhoto), len(profile.AvatarJPEG))
	}
	var menuObj map[string]any
	if err := json.Unmarshal([]byte(receivedMenu), &menuObj); err != nil || menuObj["type"] != "web_app" {
		t.Fatalf("unexpected menu_button: %q (%v)", receivedMenu, err)
	}
}

func TestSyncProfileSkipPhotoAndHTTPFallback(t *testing.T) {
	t.Parallel()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		endpoint := strings.TrimPrefix(r.URL.Path, "/botTEST_TOKEN/")
		if endpoint == "setMyProfilePhoto" || endpoint == "setChatMenuButton" {
			t.Errorf("endpoint %s should not be called", endpoint)
		}
		w.Header().Set("Content-Type", "application/json")
		if endpoint == "setMySettings" {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"ok":false,"error_code":400,"description":"Bad Request: method not available"}`))
			return
		}
		_, _ = w.Write([]byte(`{"ok":true,"result":true}`))
	}))
	defer srv.Close()

	tgBot, err := bot.New("TEST_TOKEN", bot.WithSkipGetMe(), bot.WithServerURL(srv.URL))
	if err != nil {
		t.Fatalf("bot.New: %v", err)
	}

	profile, err := DefaultBotProfile("http://localhost:8080")
	if err != nil {
		t.Fatalf("DefaultBotProfile: %v", err)
	}

	report, err := SyncProfile(context.Background(), tgBot, profile, SyncProfileOptions{SkipPhoto: true})
	if err != nil {
		t.Fatalf("SyncProfile: %v", err)
	}
	if report.PhotoSynced || report.MenuButtonSynced || report.SettingsSynced {
		t.Fatalf("unexpected synced flags: %+v", report)
	}
	if len(report.Warnings) != 2 {
		t.Fatalf("expected 2 warnings (non-HTTPS menu button + setMySettings), got %v", report.Warnings)
	}
}
