package main

import (
	"strings"
	"testing"
)

func TestLocalKeyConfiguration(t *testing.T) {
	key := strings.Repeat("0a", 32)
	env := map[string]string{"LOCAL_LOGIN_KEY": key}
	get := func(k string) string { return env[k] }
	config, err := authConfig(get)
	if err != nil || config.LocalLoginKey != key {
		t.Fatal("expected local login to be enabled")
	}
	for k, v := range map[string]string{"DEV_ALLOW_BYPASS": "1", "COOKIE_SECURE": "0", "TELEGRAM_BOT_TOKEN": "bot", "OWNER_TELEGRAM_ID": "99", "TELEGRAM_OIDC_CLIENT_ID": "oidc", "WHITELIST_TELEGRAM_IDS": "15", "LOCAL_LOGIN_KEY": "weak"} {
		env[k] = v
		if _, err := authConfig(get); err == nil {
			t.Errorf("accepted invalid %s", k)
		}
		delete(env, k)
		env["LOCAL_LOGIN_KEY"] = key
	}
}
