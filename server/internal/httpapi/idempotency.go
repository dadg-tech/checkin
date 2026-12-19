package httpapi

import (
	"crypto/sha256"
	"encoding/json"
)

// requestDigest hashes a fixed Go struct, so field order and normalized
// values are deterministic across retries and concurrent requests.
func requestDigest(value any) [32]byte {
	raw, err := json.Marshal(value)
	if err != nil {
		panic(err)
	}
	return sha256.Sum256(raw)
}
