package main

import (
	"context"
	"path/filepath"
	"strings"
	"testing"

	"checkin/server/internal/store"
	"checkin/server/internal/storetest"
)

type fakeOwner struct {
	id   int64
	text string
}

func (o *fakeOwner) SendReminder(_ context.Context, id int64, text, link string) (int64, error) {
	o.id, o.text = id, text
	return 1, nil
}

func TestPilotNoticesUseSeparateBots(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	owner := &fakeOwner{}
	var partner fakeOwner
	send := func(_ context.Context, id int64, text string) error { partner.id, partner.text = id, text; return nil }
	n := store.PilotNotice{RequestID: 5, ChatID: 11, Partner: "svc", Event: "open", State: "open"}
	deliver := func() {
		t.Helper()
		if err := sendPilotNotice(ctx, n, map[string]int64{"svc": 22}, send, owner); err != nil {
			t.Fatal(err)
		}
	}
	deliver()
	if owner.id != 0 || partner.id != 22 || !strings.Contains(partner.text, "/requests") {
		t.Fatal("partner notification misdirected")
	}
	n.Partner, n.Event = "", "reported"
	deliver()
	if owner.id != 0 {
		t.Fatal("stale notice")
	}
	n.State = "reported"
	deliver()
	if owner.id != 11 || !strings.Contains(owner.text, "наряд") {
		t.Fatal("missing work order notification")
	}
}

func TestPilotStatus(t *testing.T) {
	t.Parallel()
	env := testEnv{}
	ctx := t.Context()
	db := storetest.Open(t, filepath.Join(t.TempDir(), "checkin.sqlite"))
	env["TELEGRAM_BOT_TOKEN"] = "42:main"
	env["PARTNER_BOT_TOKEN"] = ""
	env["PILOT_PARTNERS"] = ""
	var out strings.Builder
	if err := pilotStatus(ctx, db, &out, env.get); err == nil {
		t.Fatal("disabled pilot reported as ready")
	}
	env["PILOT_PARTNERS"] = `[{"id":"svc","name":"СТО","address":"Казань","telegramId":99223344,"kind":"service"}]`
	env["PARTNER_BOT_TOKEN"] = "42:replacement"
	if _, err := readPilotConfig("42:main", env.get); err == nil {
		t.Fatal("owner bot accepted")
	}
	env["PARTNER_BOT_TOKEN"] = "88:partner-secret"
	cfg, err := readPilotConfig("42:main", env.get)
	if err != nil {
		t.Fatal(err)
	}
	if err = db.BindPartners(ctx, cfg.partners, cfg.botID); err != nil {
		t.Fatal(err)
	}
	if err = pilotStatus(ctx, db, &out, env.get); err == nil || !strings.Contains(out.String(), "awaiting /ready") {
		t.Fatal(out.String(), err)
	}
	if _, err = db.SetPartnerAvailability(ctx, cfg.partners[0], 1, true); err != nil {
		t.Fatal(err)
	}
	if err = pilotStatus(ctx, db, &out, env.get); err != nil || !strings.Contains(out.String(), "accepting") {
		t.Fatal(out.String(), err)
	}
	if strings.Contains(out.String(), "99223344") || strings.Contains(out.String(), "partner-secret") {
		t.Fatal("credentials in status")
	}

	env["ENABLE_PILOT"] = "false"
	rt, err := startPilot(ctx, db, "42:main", nil, processModes["serve"], nil, nil, nil, env.get)
	if err != nil || len(rt.partners) != 0 || rt.stop != nil {
		t.Fatalf("disabled pilot started: %+v, %v", rt, err)
	}
	env["ENABLE_PILOT"] = "true"
	out.Reset()
	if err := pilotStatus(ctx, db, &out, env.get); err != nil || !strings.Contains(out.String(), "accepting") {
		t.Fatalf("feature flag cleared partner readiness: %s, %v", out.String(), err)
	}
}

func TestPilotRequiresBothSettings(t *testing.T) {
	t.Parallel()
	env := testEnv{}
	db := storetest.Open(t, filepath.Join(t.TempDir(), "checkin.sqlite"))
	for _, cfg := range []struct{ token, partners string }{
		{"", ""},
		{"123:test", " "},
		{" ", `[{"id":"svc","kind":"service","telegramId":123,"name":"СТО","address":"Казань"}]`},
	} {
		env["PARTNER_BOT_TOKEN"] = cfg.token
		env["PILOT_PARTNERS"] = cfg.partners
		rt, err := startPilot(t.Context(), db, "", nil, processModes["serve"], nil, nil, nil, env.get)
		if err != nil || len(rt.partners) != 0 || rt.stop != nil {
			t.Fatalf("partial settings must leave the pilot off: %+v, %v", rt, err)
		}
	}
	env["PARTNER_BOT_TOKEN"] = "123:replacement"
	env["PILOT_PARTNERS"] = `[{"id":"svc","kind":"service","telegramId":123,"name":"СТО","address":"Казань"}]`
	if _, err := startPilot(t.Context(), db, "123:original", nil, processModes["serve"], nil, nil, nil, env.get); err == nil {
		t.Fatal("shared bot token accepted")
	}
}

func TestPilotChangeNotices(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		event, state, partner, contains string
	}{
		{"declined", "open", "", "отказался"},
		{"partner_cancelled", "cancelled", "", "отменён"},
		{"revision", "booked", "", "изменения"},
		{"agreed", "booked", "svc", "согласовал"},
		{"declined", "cancelled", "", ""},
		{"revision", "reported", "", ""},
		{"agreed", "cancelled", "svc", ""},
	} {
		var owner, partner fakeOwner
		send := func(_ context.Context, id int64, text string) error {
			partner.id, partner.text = id, text
			return nil
		}
		n := store.PilotNotice{RequestID: 8, ChatID: 11, Partner: tc.partner, Event: tc.event, State: tc.state}
		if err := sendPilotNotice(t.Context(), n, map[string]int64{"svc": 22}, send, &owner); err != nil {
			t.Fatal(err)
		}
		if tc.contains == "" {
			if owner.id != 0 || partner.id != 0 {
				t.Errorf("stale notice: %+v", tc)
			}
		} else if tc.partner == "" {
			if owner.id != 11 || partner.id != 0 || !strings.Contains(owner.text, tc.contains) {
				t.Errorf("owner notice: %+v", tc)
			}
		} else if partner.id != 22 || owner.id != 0 || !strings.Contains(partner.text, tc.contains) {
			t.Errorf("partner notice: %+v", tc)
		}
	}
}

func TestPilotRequiresOwnerBotForNoticeDelivery(t *testing.T) {
	t.Parallel()
	env := testEnv{
		"PARTNER_BOT_TOKEN": "88:partner",
		"PILOT_PARTNERS":    `[{"id":"svc","kind":"service","telegramId":123,"name":"СТО","address":"Казань"}]`,
	}
	if _, err := readPilotConfig("", env.get); err == nil || !strings.Contains(err.Error(), "require TELEGRAM_BOT_TOKEN") {
		t.Fatalf("expected startup error for missing owner token, got %v", err)
	}
	n := store.PilotNotice{RequestID: 8, ChatID: 11, Event: "offer", State: "open"}
	if err := sendPilotNotice(t.Context(), n, nil, nil, nil); err == nil {
		t.Fatal("owner notice was acknowledged without a sender")
	}
}
