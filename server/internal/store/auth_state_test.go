package store

import (
	"context"
	"crypto/sha256"
	"errors"
	"testing"
)

func TestAuthStateSessionAccount(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	ctx := t.Context()
	user, err := db.EnsureUserWithDefaultCar(ctx, 42, "Telegram user")
	if err != nil {
		t.Fatal(err)
	}
	if got, err := db.SessionAccount(ctx, user.ID); err != nil || got != (SessionAccount{TelegramID: 42}) {
		t.Fatalf("initial session account = %+v, %v", got, err)
	}
	if err := db.IncrementSessionEpoch(ctx, user.ID); err != nil {
		t.Fatal(err)
	}
	if got, err := db.SessionAccount(ctx, user.ID); err != nil || got != (SessionAccount{Epoch: 1, TelegramID: 42}) {
		t.Fatalf("updated session account = %+v, %v", got, err)
	}
	dadgUser, err := db.EnsureDADGUserWithDefaultCar(ctx, "issuer", "subject", "DADG user")
	if err != nil {
		t.Fatal(err)
	}
	if got, err := db.SessionAccount(ctx, dadgUser.ID); err != nil || got != (SessionAccount{}) {
		t.Fatalf("session account without Telegram = %+v, %v", got, err)
	}
	if _, err := db.SessionAccount(ctx, -1); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing session account error = %v", err)
	}
}

func TestAuthStateMiniAppExchange(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	ctx := t.Context()
	digest := sha256.Sum256([]byte("exchange"))
	for _, tc := range []struct {
		now, expiresAt int64
		claimed        bool
	}{
		{100, 110, true},
		{109, 120, false},
		{110, 120, true},
	} {
		if got, err := db.ClaimMiniAppExchange(ctx, digest, tc.now, tc.expiresAt); err != nil || got != tc.claimed {
			t.Fatalf("claim at %d = %v, %v, want %v", tc.now, got, err, tc.claimed)
		}
	}
	canceled, cancel := context.WithCancel(ctx)
	cancel()
	if err := db.ReleaseMiniAppExchange(canceled, digest); err != nil {
		t.Fatal(err)
	}
	if got, err := db.ClaimMiniAppExchange(ctx, digest, 111, 120); err != nil || !got {
		t.Fatalf("claim after release = %v, %v", got, err)
	}
}

func TestAuthStateDADGTransactions(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	ctx := t.Context()
	user, err := db.EnsureUserWithDefaultCar(ctx, 43, "Link user")
	if err != nil {
		t.Fatal(err)
	}

	t.Run("OIDC", func(t *testing.T) {
		tx := DADGOIDCTransaction{
			Nonce: "nonce", Verifier: "verifier", StartedAt: 100, ExpiresAt: 110,
			Intent: "link_handoff", LinkUserID: user.ID, ReturnTo: "/garage", LocalAuthTime: 99, SessionEpoch: 2,
		}
		if err := db.CreateDADGOIDCTransaction(ctx, "expired", "browser", tx); err != nil {
			t.Fatal(err)
		}
		tx.StartedAt, tx.ExpiresAt = 110, 120
		if err := db.CreateDADGOIDCTransaction(ctx, "current", "browser", tx); err != nil {
			t.Fatal(err)
		}
		if _, err := db.ConsumeDADGOIDCTransaction(ctx, "expired", "browser"); !errors.Is(err, ErrNotFound) {
			t.Fatalf("pruned transaction error = %v", err)
		}
		if _, err := db.ConsumeDADGOIDCTransaction(ctx, "current", "wrong-browser"); !errors.Is(err, ErrNotFound) {
			t.Fatalf("wrong browser error = %v", err)
		}
		assertAuthStateSingleConsume(t, tx, func() (DADGOIDCTransaction, error) {
			return db.ConsumeDADGOIDCTransaction(ctx, "current", "browser")
		})
	})

	t.Run("confirmation", func(t *testing.T) {
		confirmation := DADGLinkConfirmation{
			UserID: user.ID, Issuer: "issuer", Subject: "subject", ReturnTo: "/garage",
			FromHandoff: true, ExpiresAt: 110, SessionEpoch: 2,
		}
		if err := db.CreateDADGLinkConfirmation(ctx, "expired", "browser", 100, confirmation); err != nil {
			t.Fatal(err)
		}
		confirmation.ExpiresAt = 120
		if err := db.CreateDADGLinkConfirmation(ctx, "current", "browser", 110, confirmation); err != nil {
			t.Fatal(err)
		}
		if _, err := db.ConsumeDADGLinkConfirmation(ctx, "expired", "browser"); !errors.Is(err, ErrNotFound) {
			t.Fatalf("pruned confirmation error = %v", err)
		}
		if _, err := db.ConsumeDADGLinkConfirmation(ctx, "current", "wrong-browser"); !errors.Is(err, ErrNotFound) {
			t.Fatalf("wrong browser error = %v", err)
		}
		assertAuthStateSingleConsume(t, confirmation, func() (DADGLinkConfirmation, error) {
			return db.ConsumeDADGLinkConfirmation(ctx, "current", "browser")
		})
	})

	t.Run("handoff", func(t *testing.T) {
		handoff := DADGLinkHandoff{
			UserID: user.ID, ReturnTo: "/garage", LocalAuthTime: 99, ExpiresAt: 110, SessionEpoch: 2,
		}
		if err := db.CreateDADGLinkHandoff(ctx, "expired", 100, handoff); err != nil {
			t.Fatal(err)
		}
		handoff.ExpiresAt = 120
		if err := db.CreateDADGLinkHandoff(ctx, "current", 110, handoff); err != nil {
			t.Fatal(err)
		}
		if _, err := db.ConsumeDADGLinkHandoff(ctx, "expired"); !errors.Is(err, ErrNotFound) {
			t.Fatalf("pruned handoff error = %v", err)
		}
		assertAuthStateSingleConsume(t, handoff, func() (DADGLinkHandoff, error) {
			return db.ConsumeDADGLinkHandoff(ctx, "current")
		})
	})

	t.Run("proof JTI", func(t *testing.T) {
		for _, tc := range []struct {
			issuer         string
			now, expiresAt int64
			claimed        bool
		}{
			{"issuer", 100, 110, true},
			{"issuer", 109, 120, false},
			{"other-issuer", 109, 120, true},
			{"issuer", 110, 130, true},
			{"other-issuer", 110, 130, false},
		} {
			got, err := db.ClaimDADGLinkProofJTI(ctx, tc.issuer, "jti", tc.now, tc.expiresAt)
			if err != nil || got != tc.claimed {
				t.Fatalf("claim from %q at %d = %v, %v, want %v", tc.issuer, tc.now, got, err, tc.claimed)
			}
		}
	})
}

func assertAuthStateSingleConsume[T comparable](t *testing.T, want T, consume func() (T, error)) {
	t.Helper()
	type result struct {
		value T
		err   error
	}
	results := make(chan result, 2)
	for range 2 {
		go func() {
			value, err := consume()
			results <- result{value, err}
		}()
	}
	var successes, missing int
	for range 2 {
		got := <-results
		switch {
		case got.err == nil && got.value == want:
			successes++
		case errors.Is(got.err, ErrNotFound):
			missing++
		default:
			t.Errorf("consume = %+v, %v, want %+v or ErrNotFound", got.value, got.err, want)
		}
	}
	if successes != 1 || missing != 1 {
		t.Fatalf("successful consumes = %d, missing = %d, want one of each", successes, missing)
	}
}
