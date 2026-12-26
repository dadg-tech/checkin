package store

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"fmt"

	"checkin/server/internal/domain"
)

func linkDigest(token string) string {
	hash := sha256.Sum256([]byte(token))
	return base64.RawURLEncoding.EncodeToString(hash[:])
}

// Only the issuing request can recover its link on retry. The signing key stays outside SQLite.
func (s *storeCore) inviteCode(owner domain.UserID, car domain.CarID, key, created string) string {
	mac := hmac.New(sha256.New, []byte(s.inviteKey))
	fmt.Fprintf(mac, "checkin-invite-v1:%d:%d:%s:%s", owner, car, created, key)
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil)[:16])
}

func (s *AccountRepo) SetInviteKey(key string) {
	if key != "" {
		s.inviteKey = key
	}
}
