package access

import (
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-telegram/bot"
)

func TestTelegramCheckerRequiresConfirmedMembership(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name    string
		body    string
		member  bool
		wantErr error
	}{
		{"joined", `{"ok":true,"result":{"status":"member","user":{"id":88}}}`, true, nil},
		{"removed", `{"ok":true,"result":{"status":"kicked","user":{"id":88}}}`, false, nil},
		{"left", `{"ok":true,"result":{"status":"left","user":{"id":88}}}`, false, nil},
		{"wrong user", `{"ok":true,"result":{"status":"member","user":{"id":99}}}`, false, ErrMembershipUnavailable},
		{"unknown status", `{"ok":true,"result":{"status":"other","user":{"id":88}}}`, false, ErrMembershipUnavailable},
		{"admin required", `{"ok":false,"error_code":400,"description":"Bad Request: CHAT_ADMIN_REQUIRED"}`, false, ErrMembershipUnavailable},
		{"not found", `{"ok":false,"error_code":404,"description":"Not Found"}`, false, ErrMembershipUnavailable},
		{"rate limit", `{"ok":false,"error_code":429,"description":"Too Many Requests"}`, false, ErrMembershipUnavailable},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/bot123:test/getChatMember" || r.FormValue("chat_id") != "-1001234567890" || r.FormValue("user_id") != "88" {
					t.Error("unexpected getChatMember request")
				}
				_, _ = io.WriteString(w, tc.body)
			}))
			t.Cleanup(server.Close)
			client, err := bot.New("123:test", bot.WithServerURL(server.URL), bot.WithSkipGetMe())
			if err != nil {
				t.Fatal(err)
			}
			checker := TelegramChecker{Bot: client, ChatID: -1001234567890}
			member, err := checker.Member(t.Context(), 88)
			if member != tc.member || !errors.Is(err, tc.wantErr) {
				t.Fatalf("getChatMember = %v, %v", member, err)
			}
		})
	}
}
