package httpapi_test

import (
	"strings"
	"testing"

	"checkin/server/internal/auth"
)

func TestLocalKeyLoginAndRotation(t *testing.T) {
	dir := t.TempDir()
	const path = "/api/v1/auth/local-login"
	key := strings.Repeat("ac", 32)
	payload := `{"key":"` + key + `"}`
	garage := openGarage(t, dir, auth.Config{LocalLoginKey: key, CookieSecure: true}, "")
	garage.db.SetWhitelistTelegramIDs([]int64{auth.LocalAccountID})
	requireStatus(t, request(garage.handler, "POST", path, `{"key":"wrong"}`, nil), 401)
	requireStatus(t, request(garage.handler, "POST", path, payload, nil, "Origin", "https://untrusted.example"), 403)
	w := request(garage.handler, "POST", path, payload, nil)
	session := response[auth.Session](t, w, 200)
	if !session.Authenticated || !session.AuthModes.LocalKey || session.User.TelegramID != auth.LocalAccountID || session.Access.ReadOnly || session.IsAdmin || strings.Contains(w.Body.String(), key) {
		t.Fatal("expected a writable non-admin local account without credential disclosure")
	}
	cookie := sessionCookie(t, w)
	if !cookie.Secure || !cookie.HttpOnly {
		t.Fatal("insecure session cookie")
	}
	requireStatus(t, request(garage.handler, "GET", "/api/v1/cars", "", cookie), 200)
	requireStatus(t, request(garage.handler, "POST", calendarFeedPath, `{}`, cookie), 200)
	garage.close()
	rotated := openGarage(t, dir, auth.Config{LocalLoginKey: strings.Repeat("bc", 32), CookieSecure: true}, "")
	requireStatus(t, request(rotated.handler, "GET", "/api/v1/cars", "", cookie), 401)
	requireStatus(t, request(rotated.handler, "POST", path, payload, nil), 401)
	rotated.close()
	disabled := openGarage(t, dir, auth.Config{}, "")
	requireStatus(t, request(disabled.handler, "POST", path, payload, nil), 404)
}
