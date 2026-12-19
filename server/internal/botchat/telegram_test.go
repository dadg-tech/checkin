package botchat

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path"
	"strings"
	"testing"

	"github.com/go-telegram/bot"
	"github.com/go-telegram/bot/models"
)

func TestTelegramChatAPIPayloads(t *testing.T) {
	t.Parallel()
	type request struct {
		method string
		fields map[string][]string
	}
	requests := make(chan request, 8)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseMultipartForm(1 << 20); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		method := path.Base(r.URL.Path)
		requests <- request{method: method, fields: r.MultipartForm.Value}
		switch method {
		case "sendMessage":
			_, _ = io.WriteString(w, `{"ok":true,"result":{"message_id":42}}`)
		case "editMessageText":
			w.WriteHeader(http.StatusBadRequest)
			_, _ = io.WriteString(w, `{"ok":false,"error_code":400,"description":"Bad Request: message is not modified"}`)
		default:
			_, _ = io.WriteString(w, `{"ok":true,"result":true}`)
		}
	}))
	t.Cleanup(server.Close)
	client, err := bot.New("123:test", bot.WithServerURL(server.URL), bot.WithSkipGetMe())
	if err != nil {
		t.Fatal(err)
	}
	messenger := NewTelegramMessenger(client)
	ctx := t.Context()

	const link = "https://garage.example/?expense=1&tab=journal"
	id, err := messenger.Send(ctx, 777, OutgoingMessage{
		HTML: true, Text: "<b>Заправка записана</b>",
		Buttons: [][]InlineButton{{
			{Text: "Открыть запись", WebAppURL: link, Style: "primary"},
			{Text: "Отменить запись", CallbackData: "undo:exp:1"},
			{Text: "Копировать", CopyText: "5W-30 & 4,8 л"},
		}},
	})
	if err != nil || id != 42 {
		t.Fatalf("expected Telegram card ID 42, got %d, %v", id, err)
	}
	next := func(method string) map[string]string {
		t.Helper()
		got := <-requests
		if got.method != method {
			t.Fatalf("expected %s, got %s", method, got.method)
		}
		fields := make(map[string]string, len(got.fields))
		for name, values := range got.fields {
			fields[name] = strings.Join(values, "")
		}
		return fields
	}
	sent := next("sendMessage")
	if sent["chat_id"] != "777" || sent["parse_mode"] != "HTML" || sent["text"] != "<b>Заправка записана</b>" {
		t.Fatalf("unexpected Telegram message fields: %v", sent)
	}
	var keyboard models.InlineKeyboardMarkup
	if err := json.Unmarshal([]byte(sent["reply_markup"]), &keyboard); err != nil {
		t.Fatal(err)
	}
	if len(keyboard.InlineKeyboard) != 1 || len(keyboard.InlineKeyboard[0]) != 3 {
		t.Fatalf("unexpected keyboard: %+v", keyboard)
	}
	open, undo := keyboard.InlineKeyboard[0][0], keyboard.InlineKeyboard[0][1]
	if open.Style != "primary" || open.WebApp == nil || open.WebApp.URL != link || undo.CallbackData != "undo:exp:1" {
		t.Fatalf("unexpected buttons: %+v, %+v", open, undo)
	}
	copyButton := keyboard.InlineKeyboard[0][2]
	if copyButton.CopyText == nil || copyButton.CopyText.Text != "5W-30 & 4,8 л" || copyButton.CallbackData != "" {
		t.Fatalf("unexpected Telegram clipboard button: %+v", copyButton)
	}

	if err := messenger.Edit(ctx, 777, id, OutgoingMessage{Text: "Запись отменена"}); err != nil {
		t.Fatalf("editing an already-updated card must succeed: %v", err)
	}
	edited := next("editMessageText")
	if edited["message_id"] != "42" || edited["reply_markup"] != `{"inline_keyboard":[]}` {
		t.Fatalf("expected to clear buttons on the same card: %v", edited)
	}

	commands := []models.BotCommand{{Command: "add", Description: "Записать расход"}}
	if err := messenger.ConfigureChat(ctx, 777, "https://garage.example/", commands); err != nil {
		t.Fatal(err)
	}
	scope := next("setMyCommands")
	var chatScope struct {
		Type   string `json:"type"`
		ChatID int64  `json:"chat_id"`
	}
	if err := json.Unmarshal([]byte(scope["scope"]), &chatScope); err != nil || chatScope.Type != "chat" || chatScope.ChatID != 777 {
		t.Fatalf("expected an owner-only command menu, got %v: %v", scope, err)
	}
	button := next("setChatMenuButton")
	var menu models.MenuButtonWebApp
	if err := json.Unmarshal([]byte(button["menu_button"]), &menu); err != nil ||
		menu.Type != models.MenuButtonTypeWebApp || menu.Text != "Гараж" || menu.WebApp.URL != "https://garage.example/" {
		t.Fatalf("unexpected menu button: %v, %v", menu, err)
	}
}

func TestTelegramSymptomDocument(t *testing.T) {
	t.Parallel()
	const html = "<html>Стук слева</html>"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		file, header, err := r.FormFile("document")
		if err != nil {
			t.Error(err)
			http.Error(w, "document missing", http.StatusBadRequest)
			return
		}
		defer file.Close()
		body, err := io.ReadAll(file)
		if err != nil || string(body) != html || header.Filename != "checkin-sto.html" ||
			path.Base(r.URL.Path) != "sendDocument" || r.FormValue("chat_id") != "777" ||
			r.FormValue("caption") != "Для СТО" || !strings.Contains(r.FormValue("reply_markup"), "symptoms=1") {
			t.Errorf("unexpected Telegram document: %s, %q, %v, %v", header.Filename, body, r.MultipartForm.Value, err)
		}
		_, _ = io.WriteString(w, `{"ok":true,"result":{"message_id":42}}`)
	}))
	defer server.Close()
	client, err := bot.New("123:test", bot.WithServerURL(server.URL), bot.WithSkipGetMe())
	if err != nil {
		t.Fatal(err)
	}
	err = NewTelegramMessenger(client).SendDocument(t.Context(), 777, "checkin-sto.html", strings.NewReader(html), OutgoingMessage{
		Text: "Для СТО", Buttons: [][]InlineButton{{{Text: "Дневник", WebAppURL: "https://garage.example/?symptoms=1"}}},
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestTelegramReceiptDocument(t *testing.T) {
	t.Parallel()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		file, header, err := r.FormFile("document")
		if err != nil {
			t.Error(err)
			http.Error(w, "missing file", 400)
			return
		}
		defer file.Close()
		data, err := io.ReadAll(file)
		if err != nil || path.Base(r.URL.Path) != "sendDocument" || r.FormValue("chat_id") != "777" || r.FormValue("caption") != "АКБ" || header.Filename != "Чек.pdf" || string(data) != "PDF bytes" {
			t.Errorf("unexpected Telegram upload: %s %s %q %v", r.URL.Path, header.Filename, data, err)
		}
		_, _ = io.WriteString(w, `{"ok":true,"result":{"message_id":42}}`)
	}))
	t.Cleanup(srv.Close)
	client, err := bot.New("123:test", bot.WithServerURL(srv.URL), bot.WithSkipGetMe())
	if err != nil {
		t.Fatal(err)
	}
	if err := NewTelegramMessenger(client).SendDocument(t.Context(), 777, "Чек.pdf", strings.NewReader("PDF bytes"), OutgoingMessage{Text: "АКБ"}); err != nil {
		t.Fatal(err)
	}
}
