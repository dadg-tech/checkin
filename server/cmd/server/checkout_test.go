package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"checkin/server/internal/access"
	"checkin/server/internal/ops"
	"github.com/go-telegram/bot"
)

func TestCheckoutRequiresPrivateChannelAndWorkingBots(t *testing.T) {
	t.Parallel()
	const private = `{"id":-101,"type":"channel"}`
	const checkin = `{"status":"administrator","user":{"id":1,"is_bot":true}}`
	const tribute = `{"status":"administrator","user":{"id":2,"username":"Tribute","is_bot":true},"can_invite_users":true,"can_restrict_members":true,"can_edit_messages":true,"can_delete_messages":true,"can_post_messages":true}`
	const both = "[" + checkin + "," + tribute + "]"
	for _, tc := range []struct {
		name, chat, admins, member string
		ready                      bool
	}{
		{"ready", private, both, tribute, true},
		{"wrong channel", `{"id":-202,"type":"channel"}`, both, tribute, false},
		{"public", `{"id":-101,"type":"channel","username":"public"}`, both, tribute, false},
		{"forum", `{"id":-101,"type":"supergroup"}`, both, tribute, false},
		{"missing primary bot", private, "[" + tribute + "]", tribute, false},
		{"missing Tribute", private, "[" + checkin + "]", tribute, false},
		{"no entry", private, strings.ReplaceAll(both, `"can_invite_users":true`, `"can_invite_users":false`), tribute, false},
		{"no removal", private, strings.ReplaceAll(both, `"can_restrict_members":true`, `"can_restrict_members":false`), tribute, false},
		{"membership API failure", private, both, "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.FormValue("chat_id") != "-101" {
					t.Error("wrong channel")
				}
				var result string
				switch r.URL.Path {
				case "/bot1:test/getChat":
					result = tc.chat
				case "/bot1:test/getChatAdministrators":
					if r.FormValue("return_bots") != "true" {
						t.Error("bots not requested")
					}
					result = tc.admins
				case "/bot1:test/getChatMember":
					if r.FormValue("user_id") != "2" {
						t.Error("not checking Tribute")
					}
					result = tc.member
				default:
					t.Errorf("unexpected API call %s", r.URL.Path)
				}
				if result == "" {
					http.Error(w, "unavailable", 503)
					return
				}
				fmt.Fprintf(w, `{"ok":true,"result":%s}`, result)
			}))
			t.Cleanup(srv.Close)
			client, err := bot.New("1:test", bot.WithSkipGetMe(), bot.WithServerURL(srv.URL))
			if err != nil {
				t.Fatal(err)
			}
			if got := checkoutAvailable(t.Context(), client, -101); got != tc.ready {
				t.Fatalf("available=%v", got)
			}
		})
	}
}

func TestCheckoutRequiresPollingAndChannel(t *testing.T) {
	t.Parallel()
	const url = "https://web.tribute.tg/s/test"
	if access.NewGate(nil, access.Config{TributeURL: url}).TributeURL() != "" {
		t.Fatal("checkout without membership checks")
	}
	client, err := bot.New("1:test", bot.WithSkipGetMe())
	if err != nil {
		t.Fatal(err)
	}
	disabled := ops.NewPollerMonitor(false, 0, nil, nil, nil, nil)
	if monitorCheckout(t.Context(), client, clubSettings{tributeURL: url, chatIDs: []int64{-101}}, disabled, nil)() {
		t.Fatal("checkout without poller")
	}
}
